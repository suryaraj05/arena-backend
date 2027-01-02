import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  HttpException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { and, desc, eq, ne, sql } from 'drizzle-orm';
import { AuthUser } from '../common/auth.decorators';
import { isLockTimeout } from '../common/pg-error';
import { DRIZZLE, Database } from '../db/db.module';
import {
  games,
  registrationPlayers,
  registrations,
  tournaments,
  users,
} from '../db/schema';
import {
  CreateTournamentDto,
  UpdateTournamentDto,
  UpdateTournamentStateDto,
} from './dto';

const ALLOWED: Record<string, string[]> = {
  draft: ['registration_open', 'cancelled'],
  registration_open: ['registration_closed', 'cancelled'],
  registration_closed: ['registration_open', 'cancelled'],
  cancelled: [],
};

@Injectable()
export class TournamentsService {
  constructor(@Inject(DRIZZLE) private readonly db: Database) {}

  async create(adminId: string, dto: CreateTournamentDto) {
    this.assertWindow(dto.regOpensAt, dto.regClosesAt, dto.startsAt);
    const [game] = await this.db
      .select({ id: games.id, code: games.code })
      .from(games)
      .where(eq(games.id, dto.gameId))
      .limit(1);
    if (!game) {
      throw new NotFoundException({ code: 'NOT_FOUND', message: 'Game not found' });
    }
    const registrationMode = dto.registrationMode ?? 'team';
    this.assertMode(registrationMode, dto.teamSize, game.code);
    const [row] = await this.db
      .insert(tournaments)
      .values({
        gameId: dto.gameId,
        name: dto.name.trim(),
        teamSize: dto.teamSize,
        capacity: dto.capacity,
        state: 'draft',
        registrationMode,
        regOpensAt: new Date(dto.regOpensAt),
        regClosesAt: new Date(dto.regClosesAt),
        startsAt: new Date(dto.startsAt),
        createdBy: adminId,
      })
      .returning();
    return this.toPublic(row!);
  }

  async update(id: string, dto: UpdateTournamentDto) {
    return this.db.transaction(async (tx) => {
        const locked = await tx.execute<{
          state: string;
          game_id: string;
          name: string;
          team_size: number;
          capacity: number;
          slots_taken: number;
          registration_mode: string;
          room_details_release_at: Date | null;
          reg_opens_at: Date;
          reg_closes_at: Date;
          starts_at: Date;
        }>(
          sql`SELECT state, game_id, name, team_size, capacity, slots_taken,
                     registration_mode, room_details_release_at,
                     reg_opens_at, reg_closes_at, starts_at
              FROM tournaments WHERE id = ${id} FOR UPDATE`,
        );
        const currentRow = locked[0];
        if (!currentRow) {
          throw new NotFoundException({
            code: 'NOT_FOUND',
            message: 'Tournament not found',
          });
        }
        const current = {
          state: currentRow.state,
          gameId: currentRow.game_id,
          name: currentRow.name,
          teamSize: currentRow.team_size,
          capacity: currentRow.capacity,
          slotsTaken: currentRow.slots_taken,
          registrationMode: currentRow.registration_mode,
          roomDetailsReleaseAt: currentRow.room_details_release_at
            ? new Date(currentRow.room_details_release_at)
            : null,
          regOpensAt: new Date(currentRow.reg_opens_at),
          regClosesAt: new Date(currentRow.reg_closes_at),
          startsAt: new Date(currentRow.starts_at),
        };
        if (current.state === 'cancelled') {
          throw new BadRequestException({
            code: 'VALIDATION_ERROR',
            message: 'Cancelled tournaments cannot be edited',
          });
        }
        if (current.state !== 'draft') {
          if (
            dto.gameId !== undefined ||
            dto.teamSize !== undefined ||
            dto.capacity !== undefined
          ) {
            throw new BadRequestException({
              code: 'VALIDATION_ERROR',
              message: 'game, teamSize and capacity cannot change after draft',
            });
          }
        }

        const next = {
          gameId: dto.gameId ?? current.gameId,
          name: dto.name?.trim() ?? current.name,
          teamSize: dto.teamSize ?? current.teamSize,
          capacity: dto.capacity ?? current.capacity,
          registrationMode: current.registrationMode as 'team' | 'leader',
          roomDetailsReleaseAt:
            dto.roomDetailsReleaseAt === undefined
              ? current.roomDetailsReleaseAt
              : dto.roomDetailsReleaseAt
                ? new Date(dto.roomDetailsReleaseAt)
                : null,
          regOpensAt: dto.regOpensAt ? new Date(dto.regOpensAt) : current.regOpensAt,
          regClosesAt: dto.regClosesAt ? new Date(dto.regClosesAt) : current.regClosesAt,
          startsAt: dto.startsAt ? new Date(dto.startsAt) : current.startsAt,
        };
        this.assertWindow(
          next.regOpensAt.toISOString(),
          next.regClosesAt.toISOString(),
          next.startsAt.toISOString(),
        );
        if (next.capacity < current.slotsTaken) {
          throw new BadRequestException({
            code: 'VALIDATION_ERROR',
            message: 'capacity cannot be below slots taken',
          });
        }
        const [game] = await tx
          .select({ code: games.code })
          .from(games)
          .where(eq(games.id, next.gameId))
          .limit(1);
        if (!game) {
          throw new NotFoundException({ code: 'NOT_FOUND', message: 'Game not found' });
        }
        this.assertMode(next.registrationMode, next.teamSize, game.code);

        const [row] = await tx
          .update(tournaments)
          .set({ ...next, updatedAt: new Date() })
          .where(eq(tournaments.id, id))
          .returning();
        return this.toPublic(row!);
    });
  }

  async changeState(id: string, dto: UpdateTournamentStateDto) {
    try {
      return await this.db.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL lock_timeout = '5s'`);
      const locked = await tx.execute<{
        id: string;
        state: string;
      }>(sql`SELECT id, state FROM tournaments WHERE id = ${id} FOR UPDATE`);
      const current = locked[0];
      if (!current) {
        throw new NotFoundException({
          code: 'NOT_FOUND',
          message: 'Tournament not found',
        });
      }
      if (current.state === dto.state) {
        const [row] = await tx
          .select()
          .from(tournaments)
          .where(eq(tournaments.id, id))
          .limit(1);
        return this.toPublic(row!);
      }
      if (!ALLOWED[current.state]?.includes(dto.state)) {
        throw new BadRequestException({
          code: 'VALIDATION_ERROR',
          message: `Cannot change state from ${current.state} to ${dto.state}`,
        });
      }

      if (dto.state === 'cancelled') {
        await tx
          .update(registrations)
          .set({ state: 'cancelled', waitlistNo: null })
          .where(
            and(eq(registrations.tournamentId, id), ne(registrations.state, 'cancelled')),
          );
        await tx
          .update(registrationPlayers)
          .set({ active: false })
          .where(
            and(
              eq(registrationPlayers.tournamentId, id),
              eq(registrationPlayers.active, true),
            ),
          );
        const [row] = await tx
          .update(tournaments)
          .set({ state: 'cancelled', slotsTaken: 0, updatedAt: new Date() })
          .where(eq(tournaments.id, id))
          .returning();
        return this.toPublic(row!);
      }

      const [row] = await tx
        .update(tournaments)
        .set({ state: dto.state, updatedAt: new Date() })
        .where(eq(tournaments.id, id))
        .returning();
      return this.toPublic(row!);
      });
    } catch (err) {
      if (err instanceof HttpException) {
        throw err;
      }
      if (isLockTimeout(err)) {
        throw new ServiceUnavailableException({
          code: 'BUSY',
          message: 'Could not acquire a lock in time',
        });
      }
      throw err;
    }
  }

  async list(viewer?: AuthUser) {
    const rows =
      viewer?.role === 'admin'
        ? await this.db.select().from(tournaments).orderBy(desc(tournaments.createdAt))
        : await this.db
            .select()
            .from(tournaments)
            .where(ne(tournaments.state, 'draft'))
            .orderBy(desc(tournaments.createdAt));
    return rows.map((row) => this.toPublic(row));
  }

  async get(id: string, viewer?: AuthUser) {
    const [row] = await this.db
      .select()
      .from(tournaments)
      .where(eq(tournaments.id, id))
      .limit(1);
    if (!row || (row.state === 'draft' && viewer?.role !== 'admin')) {
      throw new NotFoundException({ code: 'NOT_FOUND', message: 'Tournament not found' });
    }
    return this.toPublic(row);
  }

  async listRegistrations(id: string) {
    const [tournament] = await this.db
      .select({ id: tournaments.id })
      .from(tournaments)
      .where(eq(tournaments.id, id))
      .limit(1);
    if (!tournament) {
      throw new NotFoundException({ code: 'NOT_FOUND', message: 'Tournament not found' });
    }
    const rows = await this.db
      .select({
        id: registrations.id,
        teamId: registrations.teamId,
        captainId: registrations.captainId,
        captainUsername: users.username,
        state: registrations.state,
        waitlistNo: registrations.waitlistNo,
        squadName: registrations.squadName,
        leaderName: registrations.leaderName,
        whatsapp: registrations.whatsapp,
        email: registrations.email,
        lobby: registrations.lobby,
        finalist: registrations.finalist,
        createdAt: registrations.createdAt,
        paymentProofAt: registrations.paymentProofAt,
      })
      .from(registrations)
      .innerJoin(users, eq(users.id, registrations.captainId))
      .where(eq(registrations.tournamentId, id))
      .orderBy(registrations.createdAt);
    const players = await this.db
      .select({
        registrationId: registrationPlayers.registrationId,
        userId: registrationPlayers.userId,
        ingameUid: registrationPlayers.ingameUid,
        active: registrationPlayers.active,
      })
      .from(registrationPlayers)
      .where(eq(registrationPlayers.tournamentId, id));
    return rows.map((row) => {
      const { paymentProofAt, ...rest } = row;
      return {
        ...rest,
        hasPaymentProof: paymentProofAt != null,
        gameIds: players
          .filter((player) => player.registrationId === row.id)
          .map((player) => player.ingameUid),
      };
    });
  }

  toPublic(row: typeof tournaments.$inferSelect) {
    return {
      id: row.id,
      gameId: row.gameId,
      name: row.name,
      teamSize: row.teamSize,
      capacity: row.capacity,
      slotsTaken: row.slotsTaken,
      state: row.state,
      regOpensAt: row.regOpensAt,
      regClosesAt: row.regClosesAt,
      startsAt: row.startsAt,
      registrationMode: row.registrationMode,
      roomDetailsReleaseAt: row.roomDetailsReleaseAt,
    };
  }

  private assertMode(mode: string, teamSize: number, gameCode: string) {
    if (mode === 'leader' && (teamSize !== 4 || gameCode !== 'ff_max')) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        message: 'Leader tournaments must be Free Fire MAX squads',
      });
    }
  }

  private assertWindow(opens: string, closes: string, starts: string) {
    if (!(new Date(closes) > new Date(opens))) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        message: 'regClosesAt must be after regOpensAt',
      });
    }
    if (!(new Date(starts) > new Date(closes))) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        message: 'startsAt must be after regClosesAt',
      });
    }
  }
}
