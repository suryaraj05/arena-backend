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
  registration_mode: string;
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
    email: string | null,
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

        if (tournament.registration_mode === 'leader') {
          return await this.registerLeader(tx, userId, email, tournament, dto, idempotencyKey);
        }
        if (dto.squadName || dto.leaderName || dto.whatsapp || dto.teammateUids || dto.consent) {
          throw new BadRequestException({
            code: 'VALIDATION_ERROR',
            message: 'This tournament uses team or solo registration',
          });
        }

        const roster = await this.lockAndLoadRoster(tx, userId, tournament, dto.teamId);
        const state =
          tournament.slots_taken < tournament.capacity ? 'confirmed' : 'waitlisted';
        const waitlistNo =
          state === 'waitlisted' ? tournament.next_waitlist_no : null;

        const playerValues = sql.join(
          roster.map(
            (player) => sql`(${player.userId}::uuid, ${player.ingameUid})`,
          ),
          sql`, `,
        );
        const [written] = await tx.execute<{
          id: string;
          teamId: string | null;
          state: string;
          waitlistNo: number | null;
        }>(sql`
          WITH reg AS (
            INSERT INTO registrations (tournament_id, team_id, captain_id, state, waitlist_no)
            VALUES (
              ${tournamentId}::uuid,
              ${dto.teamId ?? null}::uuid,
              ${userId}::uuid,
              ${state}::registration_state,
              ${waitlistNo}
            )
            RETURNING id, tournament_id, team_id, state, waitlist_no
          ),
          players AS (
            INSERT INTO registration_players (registration_id, tournament_id, user_id, ingame_uid, active)
            SELECT reg.id, reg.tournament_id, v.user_id, v.ingame_uid, true
            FROM reg
            CROSS JOIN (VALUES ${playerValues}) AS v(user_id, ingame_uid)
            RETURNING registration_id
          ),
          slot AS (
            UPDATE tournaments
            SET
              slots_taken = slots_taken + ${state === 'confirmed' ? 1 : 0},
              next_waitlist_no = next_waitlist_no + ${state === 'waitlisted' ? 1 : 0},
              updated_at = now()
            WHERE id = ${tournamentId}::uuid
            RETURNING id
          ),
          body AS (
            SELECT
              id,
              team_id,
              state,
              waitlist_no,
              jsonb_build_object(
                'id', id,
                'tournamentId', tournament_id,
                'teamId', team_id,
                'state', state,
                'waitlistNo', waitlist_no
              ) AS response_body
            FROM reg
          ),
          keyed AS (
            UPDATE idempotency_keys
            SET status_code = 201, response_body = body.response_body
            FROM body
            WHERE idempotency_keys.user_id = ${userId}::uuid
              AND idempotency_keys.key = ${idempotencyKey}
            RETURNING idempotency_keys.key
          )
          SELECT
            body.id,
            body.team_id AS "teamId",
            body.state,
            body.waitlist_no AS "waitlistNo"
          FROM body
        `);
        if (!written) {
          throw new ConflictException({
            code: 'CONFLICT',
            message: 'Could not store registration',
          });
        }

        return {
          status: 201,
          body: {
            id: written.id,
            tournamentId,
            teamId: written.teamId,
            state: written.state,
            waitlistNo: written.waitlistNo,
          },
        };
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
          message:
            dto.squadName || dto.teammateUids
              ? 'This squad or game ID is already registered'
              : 'This team or player is already registered',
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

      const heldSlot = holdsSlot(registration.state);
      await tx
        .update(registrations)
        .set({ state: 'cancelled', waitlistNo: null })
        .where(eq(registrations.id, registrationId));
      await tx
        .update(registrationPlayers)
        .set({ active: false })
        .where(eq(registrationPlayers.registrationId, registrationId));

      if (heldSlot) {
        await tx.execute(
          sql`UPDATE tournaments SET slots_taken = slots_taken - 1, updated_at = now() WHERE id = ${tournament.id}`,
        );
        await this.promoteNext(tx, tournament.id, tournament.registration_mode);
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

  private async registerLeader(
    tx: Tx,
    userId: string,
    email: string | null,
    tournament: TournamentLock,
    dto: CreateRegistrationDto,
    idempotencyKey: string,
  ): Promise<IdempotentResult> {
    if (dto.teamId) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        message: 'This tournament uses leader registration',
      });
    }
    const squadName = dto.squadName?.trim() ?? '';
    const leaderName = dto.leaderName?.trim() ?? '';
    if (
      !squadName ||
      !leaderName ||
      !dto.whatsapp ||
      !dto.teammateUids ||
      dto.teammateUids.length !== 3 ||
      dto.consent !== true
    ) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        message: 'Leader registration needs squadName, leaderName, whatsapp, three teammateUids, and consent',
      });
    }
    if (!email) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        message: 'Login email is required',
      });
    }
    if (tournament.team_size !== 4) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        message: 'Leader tournaments must be squad size 4',
      });
    }

    const [game] = await tx.execute<{ code: string }>(
      sql`SELECT code FROM games WHERE id = ${tournament.game_id}::uuid`,
    );
    if (game?.code !== 'ff_max') {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        message: 'Leader tournaments are Free Fire MAX',
      });
    }

    const leaderUid = await this.requireProfile(tx, userId, tournament.game_id);
    const uids = [leaderUid, ...dto.teammateUids];
    if (new Set(uids).size !== 4) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        message: 'All four game IDs must be distinct',
      });
    }

    const state = tournament.slots_taken < tournament.capacity ? 'pending' : 'waitlisted';
    const waitlistNo = state === 'waitlisted' ? tournament.next_waitlist_no : null;
    const playerValues = sql.join(
      [
        sql`(${userId}::uuid, ${leaderUid})`,
        ...dto.teammateUids.map((uid) => sql`(NULL::uuid, ${uid})`),
      ],
      sql`, `,
    );

    const [written] = await tx.execute<{
      id: string;
      state: string;
      waitlistNo: number | null;
      squadName: string;
    }>(sql`
      WITH reg AS (
        INSERT INTO registrations (
          tournament_id, team_id, captain_id, state, waitlist_no,
          squad_name, leader_name, whatsapp, email, consent_18_plus
        )
        VALUES (
          ${tournament.id}::uuid,
          NULL,
          ${userId}::uuid,
          ${state}::registration_state,
          ${waitlistNo},
          ${squadName},
          ${leaderName},
          ${dto.whatsapp},
          ${email},
          true
        )
        RETURNING id, tournament_id, state, waitlist_no, squad_name
      ),
      players AS (
        INSERT INTO registration_players (registration_id, tournament_id, user_id, ingame_uid, active)
        SELECT reg.id, reg.tournament_id, v.user_id, v.ingame_uid, true
        FROM reg
        CROSS JOIN (VALUES ${playerValues}) AS v(user_id, ingame_uid)
        RETURNING registration_id
      ),
      slot AS (
        UPDATE tournaments
        SET
          slots_taken = slots_taken + ${state === 'pending' ? 1 : 0},
          next_waitlist_no = next_waitlist_no + ${state === 'waitlisted' ? 1 : 0},
          updated_at = now()
        WHERE id = ${tournament.id}::uuid
        RETURNING id
      ),
      body AS (
        SELECT
          id,
          state,
          waitlist_no,
          squad_name,
          jsonb_build_object(
            'id', id,
            'tournamentId', tournament_id,
            'state', state,
            'waitlistNo', waitlist_no,
            'squadName', squad_name
          ) AS response_body
        FROM reg
      ),
      keyed AS (
        UPDATE idempotency_keys
        SET status_code = 201, response_body = body.response_body
        FROM body
        WHERE idempotency_keys.user_id = ${userId}::uuid
          AND idempotency_keys.key = ${idempotencyKey}
        RETURNING idempotency_keys.key
      )
      SELECT
        body.id,
        body.state,
        body.waitlist_no AS "waitlistNo",
        body.squad_name AS "squadName"
      FROM body
    `);
    if (!written) {
      throw new ConflictException({
        code: 'CONFLICT',
        message: 'Could not store registration',
      });
    }
    return {
      status: 201,
      body: {
        id: written.id,
        tournamentId: tournament.id,
        state: written.state,
        waitlistNo: written.waitlistNo,
        squadName: written.squadName,
      },
    };
  }

  async mine(userId: string, tournamentId: string) {
    const [row] = await this.db
      .select({
        id: registrations.id,
        tournamentId: registrations.tournamentId,
        teamId: registrations.teamId,
        state: registrations.state,
        waitlistNo: registrations.waitlistNo,
        squadName: registrations.squadName,
        leaderName: registrations.leaderName,
        lobby: registrations.lobby,
        finalist: registrations.finalist,
        paymentProofAt: registrations.paymentProofAt,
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
    const { paymentProofAt, ...rest } = row;
    return { ...rest, hasPaymentProof: paymentProofAt != null };
  }

  async savePaymentProof(userId: string, registrationId: string, body: unknown) {
    const bytes = asImageBuffer(body);
    if (bytes.length > PROOF_MAX_BYTES) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        message: 'Payment proof must be 4 MB or smaller',
      });
    }
    const mime = proofMime(bytes);
    if (!mime) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        message: 'Payment proof must be a JPEG, PNG, or WebP image',
      });
    }

    const [existing] = await this.db
      .select({
        id: registrations.id,
        captainId: registrations.captainId,
        state: registrations.state,
      })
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
        message: 'Only the captain can attach payment proof',
      });
    }
    if (existing.state !== 'pending' && existing.state !== 'waitlisted') {
      throw new ConflictException({
        code: 'CONFLICT',
        message: 'Payment proof can only be attached while the squad is pending or waitlisted',
      });
    }

    await this.db.execute(sql`
      UPDATE registrations
      SET
        payment_proof = ${bytes},
        payment_proof_mime = ${mime},
        payment_proof_at = now()
      WHERE id = ${registrationId}::uuid
    `);
    return { id: registrationId, hasPaymentProof: true };
  }

  async paymentProof(userId: string, registrationId: string, admin: boolean) {
    const [row] = await this.db.execute<{
      captain_id: string;
      payment_proof: Buffer | Uint8Array | null;
      payment_proof_mime: string | null;
    }>(sql`
      SELECT captain_id, payment_proof, payment_proof_mime
      FROM registrations
      WHERE id = ${registrationId}::uuid
    `);
    if (!row) {
      throw new NotFoundException({
        code: 'NOT_FOUND',
        message: 'Registration not found',
      });
    }
    if (!admin && row.captain_id !== userId) {
      throw new ForbiddenException({
        code: 'FORBIDDEN',
        message: 'Only the captain can view this payment proof',
      });
    }
    if (!row.payment_proof || !row.payment_proof_mime) {
      throw new NotFoundException({
        code: 'NOT_FOUND',
        message: 'Payment proof not found',
      });
    }
    return {
      mime: row.payment_proof_mime,
      bytes: Buffer.from(row.payment_proof),
    };
  }

  async promoteNext(tx: Tx, tournamentId: string, registrationMode: string) {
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
      .set({
        state: registrationMode === 'leader' ? 'pending' : 'confirmed',
        waitlistNo: null,
      })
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
    if (tournament.registration_mode === 'leader') {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        message: 'This tournament uses leader registration',
      });
    }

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

    const rows = await tx.execute<{
      id: string;
      game_id: string;
      captain_id: string;
      user_id: string | null;
      ingame_uid: string | null;
    }>(sql`
      SELECT t.id, t.game_id, t.captain_id, tm.user_id, gp.ingame_uid
      FROM teams t
      LEFT JOIN team_members tm ON tm.team_id = t.id
      LEFT JOIN game_profiles gp
        ON gp.user_id = tm.user_id AND gp.game_id = t.game_id
      WHERE t.id = ${teamId}::uuid
      FOR UPDATE OF t
    `);
    const team = rows[0];
    if (!team) {
      throw new NotFoundException({ code: 'NOT_FOUND', message: 'Team not found' });
    }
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

    const members = rows.filter((row) => row.user_id);
    if (members.length !== tournament.team_size) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        message: 'Roster size must equal team size',
      });
    }

    return members.map((member) => {
      if (!member.ingame_uid) {
        throw new BadRequestException({
          code: 'GAME_PROFILE_REQUIRED',
          message: 'Every player needs a game profile for this game',
        });
      }
      return { userId: member.user_id!, ingameUid: member.ingame_uid };
    });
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
      sql`SELECT id, game_id, team_size, capacity, slots_taken, state, registration_mode,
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
    const locked = await tx.execute<{
      method: string;
      path: string;
      request_hash: string;
      status_code: number | null;
      response_body: unknown;
    }>(sql`
      INSERT INTO idempotency_keys (user_id, key, method, path, request_hash)
      VALUES (${userId}::uuid, ${key}, ${method}, ${path}, ${requestHash})
      ON CONFLICT (user_id, key) DO UPDATE
        SET request_hash = idempotency_keys.request_hash
      RETURNING method, path, request_hash, status_code, response_body
    `);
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

function holdsSlot(state: string): boolean {
  return state === 'confirmed' || state === 'pending' || state === 'approved';
}

const PROOF_MAX_BYTES = 4 * 1024 * 1024;

function asImageBuffer(body: unknown): Buffer {
  if (Buffer.isBuffer(body)) {
    return body;
  }
  if (body instanceof Uint8Array) {
    return Buffer.from(body);
  }
  throw new BadRequestException({
    code: 'VALIDATION_ERROR',
    message: 'Send the payment proof as a JPEG, PNG, or WebP image',
  });
}

function proofMime(bytes: Buffer): 'image/jpeg' | 'image/png' | 'image/webp' | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'image/png';
  }
  if (
    bytes.length >= 12 &&
    bytes.subarray(0, 4).toString('ascii') === 'RIFF' &&
    bytes.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }
  return null;
}
