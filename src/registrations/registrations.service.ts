import { createHash } from 'node:crypto';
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
import { and, eq, sql } from 'drizzle-orm';
import { isLockTimeout, isUniqueViolation } from '../common/pg-error';
import { DRIZZLE, Database } from '../db/db.module';
import {
  gameProfiles,
  idempotencyKeys,
  registrationPlayers,
  registrations,
  teamMembers,
  teams,
} from '../db/schema';
import { CreateRegistrationDto } from '../tournaments/dto';

type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];

type TournamentLock = {
  id: string;
  game_id: string;
  team_size: number;
  capacity: number;
  slots_taken: number;
  state: string;
  reg_opens_at: Date;
  reg_closes_at: Date;
  starts_at: Date;
  next_waitlist_no: number;
};

export type IdempotentResult = {
  status: number;
  body: unknown;
};

@Injectable()
export class RegistrationsService {
  constructor(@Inject(DRIZZLE) private readonly db: Database) {}

  async register(
    userId: string,
    tournamentId: string,
    dto: CreateRegistrationDto,
    idempotencyKey: string,
    path: string,
  ): Promise<IdempotentResult> {
    const hash = hashRequest('POST', path, dto);
    try {
      return await this.db.transaction(async (tx) => {
        await tx.execute(sql`SET LOCAL lock_timeout = '5s'`);
        const replay = await this.claimKey(tx, userId, idempotencyKey, 'POST', path, hash);
        if (replay) {
          return replay;
        }

        const tournament = await this.lockTournament(tx, tournamentId);
        this.assertOpen(tournament);

        const roster = await this.lockAndLoadRoster(tx, userId, tournament, dto.teamId);
        const state =
          tournament.slots_taken < tournament.capacity ? 'confirmed' : 'waitlisted';
        const waitlistNo =
          state === 'waitlisted' ? tournament.next_waitlist_no : null;

        const [registration] = await tx
          .insert(registrations)
          .values({
            tournamentId,
            teamId: dto.teamId ?? null,
            captainId: userId,
            state,
            waitlistNo,
          })
          .returning();

        await tx.insert(registrationPlayers).values(
          roster.map((player) => ({
            registrationId: registration!.id,
            tournamentId,
            userId: player.userId,
            ingameUid: player.ingameUid,
            active: true,
          })),
        );

        if (state === 'confirmed') {
          await tx.execute(
            sql`UPDATE tournaments SET slots_taken = slots_taken + 1, updated_at = now() WHERE id = ${tournamentId}`,
          );
        } else {
          await tx.execute(
            sql`UPDATE tournaments SET next_waitlist_no = next_waitlist_no + 1, updated_at = now() WHERE id = ${tournamentId}`,
          );
        }

        const body = {
          id: registration!.id,
          tournamentId,
          teamId: registration!.teamId,
          state,
          waitlistNo,
        };
        await this.storeKey(tx, userId, idempotencyKey, 201, body);
        return { status: 201, body };
      });
    } catch (err) {
      if (err instanceof HttpException) {
        throw err;
      }
      if (isLockTimeout(err)) {
        throw busy();
      }
      if (isUniqueViolation(err)) {
        throw new ConflictException({
          code: 'CONFLICT',
          message: 'This team or player is already registered',
        });
      }
      throw err;
    }
  }

  async cancel(
    userId: string,
    registrationId: string,
    idempotencyKey: string,
    path: string,
  ): Promise<IdempotentResult> {
    const hash = hashRequest('POST', path, {});
    try {
      return await this.db.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL lock_timeout = '5s'`);
      const replay = await this.claimKey(tx, userId, idempotencyKey, 'POST', path, hash);
      if (replay) {
        return replay;
      }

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
      if (existing.captainId !== userId) {
        throw new ForbiddenException({
          code: 'FORBIDDEN',
          message: 'Only the captain can cancel',
        });
      }

      const tournament = await this.lockTournament(tx, existing.tournamentId);
      if (existing.teamId) {
        await this.lockTeam(tx, existing.teamId);
      }

      const [registration] = await tx
        .select()
        .from(registrations)
        .where(eq(registrations.id, registrationId))
        .limit(1);
      if (!registration || registration.captainId !== userId) {
        throw new ForbiddenException({
          code: 'FORBIDDEN',
          message: 'Only the captain can cancel',
        });
      }
      if (registration.state === 'cancelled') {
        throw new ConflictException({
          code: 'CONFLICT',
          message: 'Registration is already cancelled',
        });
      }
      if (tournament.state === 'cancelled') {
        throw new ConflictException({
          code: 'CONFLICT',
          message: 'Tournament is cancelled',
        });
      }
      if (new Date() >= new Date(tournament.starts_at)) {
        throw new ConflictException({
          code: 'CONFLICT',
          message: 'Registration can only be cancelled before startsAt',
        });
      }

      const wasConfirmed = registration.state === 'confirmed';
      await tx
        .update(registrations)
        .set({ state: 'cancelled', waitlistNo: null })
        .where(eq(registrations.id, registrationId));
      await tx
        .update(registrationPlayers)
        .set({ active: false })
        .where(eq(registrationPlayers.registrationId, registrationId));

      if (wasConfirmed) {
        await tx.execute(
          sql`UPDATE tournaments SET slots_taken = slots_taken - 1, updated_at = now() WHERE id = ${tournament.id}`,
        );
        await this.promoteNext(tx, tournament.id);
      }

      const body = { id: registrationId, state: 'cancelled' };
      await this.storeKey(tx, userId, idempotencyKey, 200, body);
      return { status: 200, body };
      });
    } catch (err) {
      if (err instanceof HttpException) {
        throw err;
      }
      if (isLockTimeout(err)) {
        throw busy();
      }
      throw err;
    }
  }

  async mine(userId: string, tournamentId: string) {
    const [row] = await this.db
      .select({
        id: registrations.id,
        tournamentId: registrations.tournamentId,
        teamId: registrations.teamId,
        state: registrations.state,
        waitlistNo: registrations.waitlistNo,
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

  private async promoteNext(tx: Tx, tournamentId: string) {
    const next = await tx.execute<{ id: string }>(
      sql`SELECT id FROM registrations
          WHERE tournament_id = ${tournamentId} AND state = 'waitlisted'
          ORDER BY waitlist_no ASC
          LIMIT 1
          FOR UPDATE`,
    );
    const promoted = next[0];
    if (!promoted) {
      return;
    }
    await tx
      .update(registrations)
      .set({ state: 'confirmed', waitlistNo: null })
      .where(eq(registrations.id, promoted.id));
    await tx.execute(
      sql`UPDATE tournaments SET slots_taken = slots_taken + 1, updated_at = now() WHERE id = ${tournamentId}`,
    );
  }

  private async lockAndLoadRoster(
    tx: Tx,
    userId: string,
    tournament: TournamentLock,
    teamId: string | undefined,
  ) {
    if (tournament.team_size === 1) {
      if (teamId) {
        throw new BadRequestException({
          code: 'VALIDATION_ERROR',
          message: 'Solo registration does not take a teamId',
        });
      }
      const profile = await this.requireProfile(tx, userId, tournament.game_id);
      return [{ userId, ingameUid: profile }];
    }

    if (!teamId) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        message: 'teamId is required',
      });
    }

    const team = await this.lockTeam(tx, teamId);
    if (team.game_id !== tournament.game_id) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        message: 'Team game must match the tournament game',
      });
    }
    if (team.captain_id !== userId) {
      throw new ForbiddenException({
        code: 'FORBIDDEN',
        message: 'Only the captain can register the team',
      });
    }

    const members = await tx
      .select({ userId: teamMembers.userId })
      .from(teamMembers)
      .where(eq(teamMembers.teamId, teamId));
    if (members.length !== tournament.team_size) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        message: 'Roster size must equal team size',
      });
    }

    const roster: { userId: string; ingameUid: string }[] = [];
    for (const member of members) {
      roster.push({
        userId: member.userId,
        ingameUid: await this.requireProfile(tx, member.userId, tournament.game_id),
      });
    }
    return roster;
  }

  private async requireProfile(tx: Tx, userId: string, gameId: string) {
    const [profile] = await tx
      .select({ ingameUid: gameProfiles.ingameUid })
      .from(gameProfiles)
      .where(and(eq(gameProfiles.userId, userId), eq(gameProfiles.gameId, gameId)))
      .limit(1);
    if (!profile) {
      throw new BadRequestException({
        code: 'GAME_PROFILE_REQUIRED',
        message: 'Every player needs a game profile for this game',
      });
    }
    return profile.ingameUid;
  }

  private assertOpen(tournament: TournamentLock) {
    if (tournament.state !== 'registration_open') {
      throw new ConflictException({
        code: 'CONFLICT',
        message: 'Tournament is not open for registration',
      });
    }
    const now = Date.now();
    if (
      now < new Date(tournament.reg_opens_at).getTime() ||
      now > new Date(tournament.reg_closes_at).getTime()
    ) {
      throw new ConflictException({
        code: 'CONFLICT',
        message: 'Registration window is closed',
      });
    }
  }

  private async lockTournament(tx: Tx, id: string): Promise<TournamentLock> {
    const rows = await tx.execute<TournamentLock>(
      sql`SELECT id, game_id, team_size, capacity, slots_taken, state,
                 reg_opens_at, reg_closes_at, starts_at, next_waitlist_no
          FROM tournaments WHERE id = ${id} FOR UPDATE`,
    );
    const row = rows[0];
    if (!row) {
      throw new NotFoundException({
        code: 'NOT_FOUND',
        message: 'Tournament not found',
      });
    }
    return row;
  }

  private async lockTeam(tx: Tx, teamId: string) {
    const rows = await tx.execute<{
      id: string;
      game_id: string;
      captain_id: string;
    }>(sql`SELECT id, game_id, captain_id FROM teams WHERE id = ${teamId} FOR UPDATE`);
    const team = rows[0];
    if (!team) {
      throw new NotFoundException({ code: 'NOT_FOUND', message: 'Team not found' });
    }
    return team;
  }

  private async claimKey(
    tx: Tx,
    userId: string,
    key: string,
    method: string,
    path: string,
    requestHash: string,
  ): Promise<IdempotentResult | null> {
    await tx
      .insert(idempotencyKeys)
      .values({ userId, key, method, path, requestHash })
      .onConflictDoNothing();

    const locked = await tx.execute<{
      method: string;
      path: string;
      request_hash: string;
      status_code: number | null;
      response_body: unknown;
    }>(
      sql`SELECT method, path, request_hash, status_code, response_body
          FROM idempotency_keys
          WHERE user_id = ${userId} AND key = ${key}
          FOR UPDATE`,
    );
    const row = locked[0];
    if (!row) {
      throw new ConflictException({
        code: 'CONFLICT',
        message: 'Could not claim Idempotency-Key',
      });
    }
    if (row.request_hash !== requestHash || row.method !== method || row.path !== path) {
      throw new ConflictException({
        code: 'CONFLICT',
        message: 'Idempotency-Key reused with a different request',
      });
    }
    if (row.status_code != null) {
      return { status: row.status_code, body: row.response_body };
    }
    return null;
  }

  private async storeKey(
    tx: Tx,
    userId: string,
    key: string,
    status: number,
    body: unknown,
  ) {
    await tx
      .update(idempotencyKeys)
      .set({ statusCode: status, responseBody: body })
      .where(and(eq(idempotencyKeys.userId, userId), eq(idempotencyKeys.key, key)));
  }
}

export function requireIdempotencyKey(header: string | undefined): string {
  const key = header?.trim();
  if (!key) {
    throw new BadRequestException({
      code: 'VALIDATION_ERROR',
      message: 'Idempotency-Key is required',
    });
  }
  return key;
}

function busy(): ServiceUnavailableException {
  return new ServiceUnavailableException({
    code: 'BUSY',
    message: 'Could not acquire a lock in time',
  });
}

function hashRequest(method: string, path: string, body: unknown): string {
  return createHash('sha256')
    .update(JSON.stringify({ method, path, body }))
    .digest('hex');
}
