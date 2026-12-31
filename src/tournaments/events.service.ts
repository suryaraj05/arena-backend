import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  Inject,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { and, desc, eq, sql } from 'drizzle-orm';
import { isLockTimeout, isUniqueViolation } from '../common/pg-error';
import { DRIZZLE, Database } from '../db/db.module';
import {
  registrationPlayers,
  registrationResults,
  registrations,
  tournamentAnnouncements,
  tournamentRooms,
  tournaments,
} from '../db/schema';
import { RegistrationsService } from '../registrations/registrations.service';
import { compareResults, RankedResult, scoreResult, stillTied } from './scoring';

type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];
type Round = 'qualifier' | 'final';

@Injectable()
export class EventsService {
  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    private readonly registrations: RegistrationsService,
  ) {}

  async announcements(userId: string, tournamentId: string) {
    await this.requireEntry(userId, tournamentId);
    return this.db
      .select({
        id: tournamentAnnouncements.id,
        body: tournamentAnnouncements.body,
        createdAt: tournamentAnnouncements.createdAt,
      })
      .from(tournamentAnnouncements)
      .where(eq(tournamentAnnouncements.tournamentId, tournamentId))
      .orderBy(desc(tournamentAnnouncements.createdAt));
  }

  async room(userId: string, tournamentId: string, round: Round) {
    const [tournament] = await this.db
      .select()
      .from(tournaments)
      .where(eq(tournaments.id, tournamentId))
      .limit(1);
    if (!tournament) {
      throw new NotFoundException({ code: 'NOT_FOUND', message: 'Tournament not found' });
    }
    if (!tournament.roomDetailsReleaseAt) {
      throw new ForbiddenException({
        code: 'FORBIDDEN',
        message: 'Room details are not released',
      });
    }
    if (Date.now() < tournament.roomDetailsReleaseAt.getTime()) {
      throw new ForbiddenException({
        code: 'FORBIDDEN',
        message: 'Room details are not released',
      });
    }

    const entry = await this.requireEntry(userId, tournamentId);
    if (entry.state !== 'approved') {
      throw new ForbiddenException({
        code: 'FORBIDDEN',
        message: 'Room details are only for approved entries',
      });
    }

    const lobby = round === 'final' ? 1 : entry.lobby;
    if (round === 'final' && !entry.finalist) {
      throw new ForbiddenException({
        code: 'FORBIDDEN',
        message: 'Final room is only for finalists',
      });
    }
    if (round === 'qualifier' && (lobby == null || lobby < 1 || lobby > 5)) {
      throw new ForbiddenException({
        code: 'FORBIDDEN',
        message: 'No lobby assigned',
      });
    }

    const [room] = await this.db
      .select({
        roomId: tournamentRooms.roomId,
        roomPassword: tournamentRooms.roomPassword,
        round: tournamentRooms.round,
        lobby: tournamentRooms.lobby,
      })
      .from(tournamentRooms)
      .where(
        and(
          eq(tournamentRooms.tournamentId, tournamentId),
          eq(tournamentRooms.round, round),
          eq(tournamentRooms.lobby, lobby!),
        ),
      )
      .limit(1);
    if (!room) {
      throw new NotFoundException({
        code: 'NOT_FOUND',
        message: 'Room details are not set',
      });
    }
    return room;
  }

  async leaderboard(tournamentId: string) {
    const [tournament] = await this.db
      .select({ id: tournaments.id, state: tournaments.state })
      .from(tournaments)
      .where(eq(tournaments.id, tournamentId))
      .limit(1);
    if (!tournament || tournament.state === 'draft') {
      throw new NotFoundException({ code: 'NOT_FOUND', message: 'Tournament not found' });
    }

    const qualifier = await this.rankedRound(tournamentId, 'qualifier');
    const final = await this.rankedRound(tournamentId, 'final');
    return {
      qualifier: qualifier.map(publicRank),
      final: final.map(publicRank),
      needsAdminDecision:
        hasUnresolvedTie(qualifier) || hasUnresolvedTie(final),
    };
  }

  async createAnnouncement(adminId: string, tournamentId: string, body: string) {
    await this.requireTournament(tournamentId);
    const text = body.trim();
    if (!text) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        message: 'body is required',
      });
    }
    const [row] = await this.db
      .insert(tournamentAnnouncements)
      .values({ tournamentId, body: text, createdBy: adminId })
      .returning({
        id: tournamentAnnouncements.id,
        body: tournamentAnnouncements.body,
        createdAt: tournamentAnnouncements.createdAt,
      });
    return row;
  }

  async upsertRoom(
    tournamentId: string,
    round: Round,
    lobby: number,
    roomId: string,
    roomPassword: string,
  ) {
    await this.requireTournament(tournamentId);
    if (round === 'qualifier' && (lobby < 1 || lobby > 5)) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        message: 'Qualifier lobby must be 1-5',
      });
    }
    if (round === 'final' && lobby !== 1) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        message: 'Final uses lobby 1',
      });
    }
    const id = roomId.trim();
    const password = roomPassword.trim();
    if (!id || !password) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        message: 'roomId and roomPassword are required',
      });
    }
    await this.db
      .insert(tournamentRooms)
      .values({
        tournamentId,
        round,
        lobby,
        roomId: id,
        roomPassword: password,
      })
      .onConflictDoUpdate({
        target: [tournamentRooms.tournamentId, tournamentRooms.round, tournamentRooms.lobby],
        set: { roomId: id, roomPassword: password },
      });
    return { tournamentId, round, lobby, roomId: id };
  }

  async approve(registrationId: string) {
    return this.withLock(registrationId, async (tx, tournament, registration) => {
      if (registration.state !== 'pending') {
        throw new ConflictException({
          code: 'CONFLICT',
          message: 'Only pending entries can be approved',
        });
      }
      await tx
        .update(registrations)
        .set({ state: 'approved' })
        .where(eq(registrations.id, registrationId));
      return { id: registrationId, state: 'approved', tournamentId: tournament.id };
    });
  }

  async reject(registrationId: string) {
    return this.withLock(registrationId, async (tx, tournament, registration) => {
      if (registration.state === 'rejected' || registration.state === 'cancelled') {
        throw new ConflictException({
          code: 'CONFLICT',
          message: 'Registration is already closed',
        });
      }
      const held =
        registration.state === 'pending' || registration.state === 'approved';
      await tx
        .update(registrations)
        .set({ state: 'rejected', waitlistNo: null })
        .where(eq(registrations.id, registrationId));
      await tx
        .update(registrationPlayers)
        .set({ active: false })
        .where(eq(registrationPlayers.registrationId, registrationId));
      if (held) {
        await tx.execute(
          sql`UPDATE tournaments SET slots_taken = slots_taken - 1, updated_at = now() WHERE id = ${tournament.id}`,
        );
        await this.registrations.promoteNext(
          tx,
          tournament.id,
          tournament.registrationMode,
        );
      }
      return { id: registrationId, state: 'rejected' };
    });
  }

  async assignLobby(registrationId: string, lobby: number) {
    return this.withLock(registrationId, async (tx, tournament, registration) => {
      if (registration.state !== 'approved') {
        throw new ConflictException({
          code: 'CONFLICT',
          message: 'Only approved entries can be assigned a lobby',
        });
      }
      const counted = await tx.execute<{ count: number }>(
        sql`SELECT count(*)::int AS count FROM registrations
            WHERE tournament_id = ${tournament.id}
              AND lobby = ${lobby}
              AND state = 'approved'
              AND id <> ${registrationId}`,
      );
      if ((counted[0]?.count ?? 0) >= 12) {
        throw new ConflictException({
          code: 'CONFLICT',
          message: 'Lobby already has 12 squads',
        });
      }
      await tx
        .update(registrations)
        .set({ lobby })
        .where(eq(registrations.id, registrationId));
      return { id: registrationId, lobby };
    });
  }

  async upsertResult(
    registrationId: string,
    round: Round,
    placement: number,
    kills: number,
  ) {
    return this.withLock(registrationId, async (tx, tournament, registration) => {
      if (registration.state !== 'approved') {
        throw new ConflictException({
          code: 'CONFLICT',
          message: 'Results are only for approved entries',
        });
      }
      if (round === 'qualifier' && registration.lobby == null) {
        throw new BadRequestException({
          code: 'VALIDATION_ERROR',
          message: 'Assign a qualifier lobby first',
        });
      }
      if (round === 'final' && !registration.finalist) {
        throw new BadRequestException({
          code: 'VALIDATION_ERROR',
          message: 'Final results are only for finalists',
        });
      }

      const clash =
        round === 'qualifier'
          ? await tx.execute<{ id: string }>(
              sql`SELECT r.id FROM registrations r
                  JOIN registration_results rr ON rr.registration_id = r.id
                  WHERE r.tournament_id = ${tournament.id}
                    AND r.lobby = ${registration.lobby}
                    AND rr.round = 'qualifier'
                    AND rr.placement = ${placement}
                    AND r.id <> ${registrationId}`,
            )
          : await tx.execute<{ id: string }>(
              sql`SELECT rr.registration_id AS id FROM registration_results rr
                  JOIN registrations r ON r.id = rr.registration_id
                  WHERE r.tournament_id = ${tournament.id}
                    AND rr.round = 'final'
                    AND rr.placement = ${placement}
                    AND r.id <> ${registrationId}`,
            );
      if (clash[0]) {
        throw new ConflictException({
          code: 'CONFLICT',
          message: 'That placement is already used in this round',
        });
      }

      await tx
        .insert(registrationResults)
        .values({ registrationId, round, placement, kills })
        .onConflictDoUpdate({
          target: [registrationResults.registrationId, registrationResults.round],
          set: { placement, kills },
        });
      const scored = scoreResult(placement, kills);
      return {
        registrationId,
        round,
        placement,
        kills,
        points: scored.points,
        killPoints: scored.killPoints,
      };
    });
  }

  async setTieBreak(registrationId: string, adminTieBreak: number) {
    const [row] = await this.db
      .update(registrations)
      .set({ adminTieBreak })
      .where(eq(registrations.id, registrationId))
      .returning({ id: registrations.id, adminTieBreak: registrations.adminTieBreak });
    if (!row) {
      throw new NotFoundException({
        code: 'NOT_FOUND',
        message: 'Registration not found',
      });
    }
    return row;
  }

  async setFinalist(registrationId: string, finalist: boolean) {
    const [row] = await this.db
      .update(registrations)
      .set({ finalist })
      .where(eq(registrations.id, registrationId))
      .returning({ id: registrations.id, finalist: registrations.finalist });
    if (!row) {
      throw new NotFoundException({
        code: 'NOT_FOUND',
        message: 'Registration not found',
      });
    }
    return row;
  }

  async computeFinalists(tournamentId: string) {
    await this.requireTournament(tournamentId);
    const rankedByLobby: RankedResult[][] = [];
    for (let lobby = 1; lobby <= 5; lobby += 1) {
      const rows = (await this.rankedRound(tournamentId, 'qualifier'))
        .filter((row) => row.lobby === lobby)
        .sort(compareResults);
      if (rows.length !== 12) {
        throw new ConflictException({
          code: 'CONFLICT',
          message: `Lobby ${lobby} needs 12 qualifier results`,
        });
      }
      rankedByLobby.push(rows);
    }

    let needsAdminDecision = false;
    const finalistIds = new Set<string>();
    const thirds: RankedResult[] = [];
    for (const rows of rankedByLobby) {
      if (stillTied(rows[1]!, rows[2]!)) {
        needsAdminDecision = true;
      }
      finalistIds.add(rows[0]!.registrationId);
      finalistIds.add(rows[1]!.registrationId);
      thirds.push(rows[2]!);
    }
    thirds.sort(compareResults);
    if (stillTied(thirds[1]!, thirds[2]!)) {
      needsAdminDecision = true;
    }

    if (!needsAdminDecision) {
      finalistIds.add(thirds[0]!.registrationId);
      finalistIds.add(thirds[1]!.registrationId);
      await this.db.transaction(async (tx) => {
        await tx
          .update(registrations)
          .set({ finalist: false })
          .where(eq(registrations.tournamentId, tournamentId));
        for (const id of finalistIds) {
          await tx
            .update(registrations)
            .set({ finalist: true })
            .where(eq(registrations.id, id));
        }
      });
    }

    return {
      needsAdminDecision,
      finalistIds: needsAdminDecision ? [] : [...finalistIds],
    };
  }

  private async rankedRound(tournamentId: string, round: Round): Promise<RankedResult[]> {
    const rows = await this.db.execute<{
      registration_id: string;
      squad_name: string;
      lobby: number | null;
      placement: number;
      kills: number;
      admin_tie_break: number | null;
    }>(sql`
      SELECT r.id AS registration_id, r.squad_name, r.lobby, rr.placement, rr.kills, r.admin_tie_break
      FROM registration_results rr
      JOIN registrations r ON r.id = rr.registration_id
      WHERE r.tournament_id = ${tournamentId}::uuid
        AND rr.round = ${round}::tournament_round
        AND r.squad_name IS NOT NULL
    `);
    return rows
      .map((row) => {
        const scored = scoreResult(row.placement, row.kills);
        return {
          registrationId: row.registration_id,
          squadName: row.squad_name,
          lobby: row.lobby,
          placement: row.placement,
          kills: row.kills,
          adminTieBreak: row.admin_tie_break,
          points: scored.points,
          killPoints: scored.killPoints,
        };
      })
      .sort(compareResults);
  }

  private async requireEntry(userId: string, tournamentId: string) {
    const [row] = await this.db
      .select({
        id: registrations.id,
        state: registrations.state,
        lobby: registrations.lobby,
        finalist: registrations.finalist,
      })
      .from(registrationPlayers)
      .innerJoin(registrations, eq(registrations.id, registrationPlayers.registrationId))
      .where(
        and(
          eq(registrationPlayers.tournamentId, tournamentId),
          eq(registrationPlayers.userId, userId),
          eq(registrationPlayers.active, true),
        ),
      )
      .limit(1);
    if (!row) {
      throw new NotFoundException({
        code: 'NOT_FOUND',
        message: 'Registration not found',
      });
    }
    return row;
  }

  private async requireTournament(id: string) {
    const [row] = await this.db
      .select({ id: tournaments.id })
      .from(tournaments)
      .where(eq(tournaments.id, id))
      .limit(1);
    if (!row) {
      throw new NotFoundException({
        code: 'NOT_FOUND',
        message: 'Tournament not found',
      });
    }
    return row;
  }

  private async withLock<T>(
    registrationId: string,
    fn: (
      tx: Tx,
      tournament: { id: string; registrationMode: string },
      registration: typeof registrations.$inferSelect,
    ) => Promise<T>,
  ): Promise<T> {
    try {
      return await this.db.transaction(async (tx) => {
        await tx.execute(sql`SET LOCAL lock_timeout = '5s'`);
        const [existing] = await tx
          .select()
          .from(registrations)
          .where(eq(registrations.id, registrationId))
          .limit(1);
        if (!existing) {
          throw new NotFoundException({
            code: 'NOT_FOUND',
            message: 'Registration not found',
          });
        }
        const locked = await tx.execute<{
          id: string;
          registration_mode: string;
        }>(
          sql`SELECT id, registration_mode FROM tournaments WHERE id = ${existing.tournamentId} FOR UPDATE`,
        );
        const tournament = locked[0];
        if (!tournament) {
          throw new NotFoundException({
            code: 'NOT_FOUND',
            message: 'Tournament not found',
          });
        }
        const [registration] = await tx
          .select()
          .from(registrations)
          .where(eq(registrations.id, registrationId))
          .limit(1);
        return fn(
          tx,
          { id: tournament.id, registrationMode: tournament.registration_mode },
          registration!,
        );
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
      if (isUniqueViolation(err)) {
        throw new ConflictException({
          code: 'CONFLICT',
          message: 'Conflict',
        });
      }
      throw err;
    }
  }
}

function publicRank(row: RankedResult) {
  return {
    squadName: row.squadName,
    lobby: row.lobby,
    placement: row.placement,
    kills: row.kills,
    points: row.points,
    killPoints: row.killPoints,
  };
}

function hasUnresolvedTie(rows: RankedResult[]): boolean {
  for (let i = 0; i < rows.length - 1; i += 1) {
    if (stillTied(rows[i]!, rows[i + 1]!)) {
      return true;
    }
  }
  return false;
}
