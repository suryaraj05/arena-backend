import { randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { createSql } from '../src/db/sql';
import { createTestApp } from './create-app';
import { startTestJwks, TestJwks } from './jwks';

type Player = { id: string; username: string; token: string };

describe('tournaments and registration', () => {
  let jwks: TestJwks;
  let app: INestApplication;
  let bgmiId: string;
  let admin: Player;
  const sql = createSql(
    process.env.DATABASE_URL ?? 'postgres://arena:arena@localhost:55432/arena',
    1,
  );
  const createdIds: string[] = [];

  beforeAll(async () => {
    jwks = await startTestJwks();
    process.env.AUTH_ISSUER = jwks.issuer;
    process.env.AUTH_AUDIENCE = jwks.audience;
    process.env.AUTH_JWKS_URL = jwks.jwksUrl;
    app = await createTestApp();
    const games = await request(app.getHttpServer()).get('/api/v1/games').expect(200);
    bgmiId = games.body.find((g: { code: string }) => g.code === 'bgmi').id;
    admin = await makePlayer('adm');
    await sql`UPDATE users SET role = 'admin' WHERE id = ${admin.id}`;
  });

  afterAll(async () => {
    if (createdIds.length > 0) {
      await sql`DELETE FROM idempotency_keys WHERE user_id = ANY(${createdIds})`;
      await sql`DELETE FROM registration_players WHERE user_id = ANY(${createdIds})`;
      await sql`DELETE FROM registrations WHERE captain_id = ANY(${createdIds})`;
      await sql`DELETE FROM tournaments WHERE created_by = ANY(${createdIds})`;
      await sql`DELETE FROM team_invites WHERE invitee_id = ANY(${createdIds})`;
      await sql`DELETE FROM team_members WHERE user_id = ANY(${createdIds})`;
      await sql`DELETE FROM teams WHERE captain_id = ANY(${createdIds})`;
      await sql`DELETE FROM game_profiles WHERE user_id = ANY(${createdIds})`;
      await sql`DELETE FROM users WHERE id = ANY(${createdIds})`;
    }
    await sql.end({ timeout: 5 });
    await app.close();
    await jwks.close();
  });

  async function makePlayer(prefix: string): Promise<Player> {
    const id = randomUUID();
    createdIds.push(id);
    const username = `${prefix}_${id.replace(/-/g, '').slice(0, 10)}`;
    await sql`
      INSERT INTO users (id, username, dob)
      VALUES (${id}, ${username}, '2000-01-01')
    `;
    const uid = BigInt(`0x${id.replace(/-/g, '').slice(0, 15)}`)
      .toString()
      .slice(0, 12)
      .padStart(12, '3');
    await sql`
      INSERT INTO game_profiles (user_id, game_id, ingame_uid)
      VALUES (${id}, ${bgmiId}, ${uid})
    `;
    return { id, username, token: await jwks.sign({ sub: id }) };
  }

  function window() {
    const now = Date.now();
    return {
      regOpensAt: new Date(now - 60_000).toISOString(),
      regClosesAt: new Date(now + 60 * 60_000).toISOString(),
      startsAt: new Date(now + 2 * 60 * 60_000).toISOString(),
    };
  }

  async function makeDuoTeam(prefix: string) {
    const captain = await makePlayer(`${prefix}c`);
    const member = await makePlayer(`${prefix}m`);
    const team = await request(app.getHttpServer())
      .post('/api/v1/teams')
      .set('Authorization', `Bearer ${captain.token}`)
      .send({ gameId: bgmiId, name: `${prefix} ${captain.id.slice(0, 6)}` })
      .expect(201);
    const invite = await request(app.getHttpServer())
      .post(`/api/v1/teams/${team.body.id}/invites`)
      .set('Authorization', `Bearer ${captain.token}`)
      .send({ username: member.username })
      .expect(201);
    await request(app.getHttpServer())
      .post(`/api/v1/invites/${invite.body.id}/accept`)
      .set('Authorization', `Bearer ${member.token}`)
      .expect(201);
    return { captain, member, teamId: team.body.id as string };
  }

  async function openTournament(opts: {
    teamSize: number;
    capacity: number;
    name: string;
  }) {
    const created = await request(app.getHttpServer())
      .post('/api/v1/admin/tournaments')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({
        gameId: bgmiId,
        name: opts.name,
        teamSize: opts.teamSize,
        capacity: opts.capacity,
        ...window(),
      })
      .expect(201);
    await request(app.getHttpServer())
      .post(`/api/v1/admin/tournaments/${created.body.id}/state`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ state: 'registration_open' })
      .expect(201);
    return created.body.id as string;
  }

  function register(player: Player, tournamentId: string, body: object, key: string) {
    return request(app.getHttpServer())
      .post(`/api/v1/tournaments/${tournamentId}/registrations`)
      .set('Authorization', `Bearer ${player.token}`)
      .set('Idempotency-Key', key)
      .send(body);
  }

  async function runConcurrencySuite(round: number): Promise<{
    removalWinner: 'registration' | 'removal';
    tournamentCancelWinner: 'registration' | 'cancel';
  }> {
    const soloPlayers = await Promise.all(
      Array.from({ length: 100 }, (_, i) => makePlayer(`s${round}_${i}`)),
    );
    const soloId = await openTournament({
      teamSize: 1,
      capacity: 10,
      name: `Solo ${round} ${randomUUID().slice(0, 8)}`,
    });

    const soloResults = await Promise.all(
      soloPlayers.map((player, i) =>
        register(player, soloId, {}, `solo-${round}-${i}-${player.id}`),
      ),
    );
    const confirmed = soloResults.filter((r) => r.body.state === 'confirmed');
    const waitlisted = soloResults.filter((r) => r.body.state === 'waitlisted');
    expect(soloResults.every((r) => r.status === 201)).toBe(true);
    expect(confirmed).toHaveLength(10);
    expect(waitlisted).toHaveLength(90);
    const waitNos = waitlisted.map((r) => r.body.waitlistNo).sort((a, b) => a - b);
    expect(waitNos).toEqual(Array.from({ length: 90 }, (_, i) => i + 1));
    const dbWaitNos = await sql<{ waitlist_no: number }[]>`
      SELECT waitlist_no FROM registrations
      WHERE tournament_id = ${soloId} AND state = 'waitlisted'
      ORDER BY waitlist_no
    `;
    expect(dbWaitNos.map((r) => r.waitlist_no)).toEqual(
      Array.from({ length: 90 }, (_, i) => i + 1),
    );
    const [soloRow] = await sql<{ slots_taken: number }[]>`
      SELECT slots_taken FROM tournaments WHERE id = ${soloId}
    `;
    expect(soloRow?.slots_taken).toBe(10);

    const shared = await makePlayer(`sh${round}`);
    const capA = await makePlayer(`ca${round}`);
    const capB = await makePlayer(`cb${round}`);
    const teamA = await request(app.getHttpServer())
      .post('/api/v1/teams')
      .set('Authorization', `Bearer ${capA.token}`)
      .send({ gameId: bgmiId, name: `A ${round} ${capA.id.slice(0, 6)}` })
      .expect(201);
    const teamB = await request(app.getHttpServer())
      .post('/api/v1/teams')
      .set('Authorization', `Bearer ${capB.token}`)
      .send({ gameId: bgmiId, name: `B ${round} ${capB.id.slice(0, 6)}` })
      .expect(201);
    for (const [team, captain] of [
      [teamA.body.id, capA],
      [teamB.body.id, capB],
    ] as const) {
      const invite = await request(app.getHttpServer())
        .post(`/api/v1/teams/${team}/invites`)
        .set('Authorization', `Bearer ${captain.token}`)
        .send({ username: shared.username })
        .expect(201);
      await request(app.getHttpServer())
        .post(`/api/v1/invites/${invite.body.id}/accept`)
        .set('Authorization', `Bearer ${shared.token}`)
        .expect(201);
    }
    const duoId = await openTournament({
      teamSize: 2,
      capacity: 8,
      name: `Duo ${round} ${randomUUID().slice(0, 8)}`,
    });
    const [regA, regB] = await Promise.all([
      register(capA, duoId, { teamId: teamA.body.id }, `duo-a-${round}`),
      register(capB, duoId, { teamId: teamB.body.id }, `duo-b-${round}`),
    ]);
    expect([regA.status, regB.status].sort()).toEqual([201, 409]);
    const activeShared = await sql`
      SELECT id FROM registration_players
      WHERE tournament_id = ${duoId} AND user_id = ${shared.id} AND active
    `;
    expect(activeShared).toHaveLength(1);
    const duoRegs = await sql`
      SELECT id FROM registrations
      WHERE tournament_id = ${duoId} AND state <> 'cancelled'
    `;
    expect(duoRegs).toHaveLength(1);

    const raceCap = await makePlayer(`rc${round}`);
    const raceMem = await makePlayer(`rm${round}`);
    const raceTeam = await request(app.getHttpServer())
      .post('/api/v1/teams')
      .set('Authorization', `Bearer ${raceCap.token}`)
      .send({ gameId: bgmiId, name: `R ${round} ${raceCap.id.slice(0, 6)}` })
      .expect(201);
    const raceInvite = await request(app.getHttpServer())
      .post(`/api/v1/teams/${raceTeam.body.id}/invites`)
      .set('Authorization', `Bearer ${raceCap.token}`)
      .send({ username: raceMem.username })
      .expect(201);
    await request(app.getHttpServer())
      .post(`/api/v1/invites/${raceInvite.body.id}/accept`)
      .set('Authorization', `Bearer ${raceMem.token}`)
      .expect(201);
    const raceTour = await openTournament({
      teamSize: 2,
      capacity: 4,
      name: `Race ${round} ${randomUUID().slice(0, 8)}`,
    });
    const [regRace, removeRace] = await Promise.all([
      register(raceCap, raceTour, { teamId: raceTeam.body.id }, `race-${round}`),
      request(app.getHttpServer())
        .delete(`/api/v1/teams/${raceTeam.body.id}/members/${raceMem.id}`)
        .set('Authorization', `Bearer ${raceCap.token}`),
    ]);
    const racePlayers = await sql<{ user_id: string }[]>`
      SELECT user_id FROM registration_players
      WHERE tournament_id = ${raceTour} AND active
    `;
    expect([0, 2]).toContain(racePlayers.length);
    let removalWinner: 'registration' | 'removal';
    if (regRace.status === 201) {
      removalWinner = 'registration';
      expect(racePlayers.map((r) => r.user_id).sort()).toEqual(
        [raceCap.id, raceMem.id].sort(),
      );
    } else {
      removalWinner = 'removal';
      expect(regRace.status).toBe(400);
      expect(removeRace.status).toBe(204);
      expect(racePlayers).toHaveLength(0);
    }

    const promoTeams: { teamId: string; captain: Player }[] = [];
    for (let i = 0; i < 4; i += 1) {
      const captain = await makePlayer(`pc${round}_${i}`);
      const member = await makePlayer(`pm${round}_${i}`);
      const team = await request(app.getHttpServer())
        .post('/api/v1/teams')
        .set('Authorization', `Bearer ${captain.token}`)
        .send({ gameId: bgmiId, name: `P${round}${i} ${captain.id.slice(0, 6)}` })
        .expect(201);
      const invite = await request(app.getHttpServer())
        .post(`/api/v1/teams/${team.body.id}/invites`)
        .set('Authorization', `Bearer ${captain.token}`)
        .send({ username: member.username })
        .expect(201);
      await request(app.getHttpServer())
        .post(`/api/v1/invites/${invite.body.id}/accept`)
        .set('Authorization', `Bearer ${member.token}`)
        .expect(201);
      promoTeams.push({ teamId: team.body.id, captain });
    }
    const promoId = await openTournament({
      teamSize: 2,
      capacity: 2,
      name: `Promo ${round} ${randomUUID().slice(0, 8)}`,
    });
    const promoRegs: { id: string; teamId: string; state: string; captain: Player }[] =
      [];
    for (const [i, entry] of promoTeams.entries()) {
      const res = await register(
        entry.captain,
        promoId,
        { teamId: entry.teamId },
        `promo-${round}-${i}`,
      );
      expect(res.status).toBe(201);
      promoRegs.push({ ...res.body, captain: entry.captain });
    }
    const confirmedPromo = promoRegs.filter((r) => r.state === 'confirmed');
    const waitlistedPromo = promoRegs.filter((r) => r.state === 'waitlisted');
    expect(confirmedPromo).toHaveLength(2);
    expect(waitlistedPromo).toHaveLength(2);
    const [cancelA, cancelB] = await Promise.all([
      request(app.getHttpServer())
        .post(`/api/v1/registrations/${confirmedPromo[0]!.id}/cancel`)
        .set('Authorization', `Bearer ${confirmedPromo[0]!.captain.token}`)
        .set('Idempotency-Key', `c1-${round}`),
      request(app.getHttpServer())
        .post(`/api/v1/registrations/${confirmedPromo[1]!.id}/cancel`)
        .set('Authorization', `Bearer ${confirmedPromo[1]!.captain.token}`)
        .set('Idempotency-Key', `c2-${round}`),
    ]);
    expect(cancelA.status).toBe(200);
    expect(cancelB.status).toBe(200);
    const promoted = await sql<{ team_id: string }[]>`
      SELECT team_id FROM registrations
      WHERE tournament_id = ${promoId} AND state = 'confirmed'
    `;
    const promotedTeamIds = promoted.map((r) => r.team_id).sort();
    const expectedTeamIds = waitlistedPromo.map((r) => r.teamId).sort();
    expect(promotedTeamIds).toEqual(expectedTeamIds);
    expect(new Set(promotedTeamIds).size).toBe(2);
    const [promoSlots] = await sql<{ slots_taken: number }[]>`
      SELECT slots_taken FROM tournaments WHERE id = ${promoId}
    `;
    expect(promoSlots?.slots_taken).toBe(2);

    const cancelPlayer = await makePlayer(`tc${round}`);
    const cancelTour = await openTournament({
      teamSize: 1,
      capacity: 4,
      name: `TCancel ${round} ${randomUUID().slice(0, 8)}`,
    });
    const [regCancel, tourCancel] = await Promise.all([
      register(cancelPlayer, cancelTour, {}, `tc-${round}`),
      request(app.getHttpServer())
        .post(`/api/v1/admin/tournaments/${cancelTour}/state`)
        .set('Authorization', `Bearer ${admin.token}`)
        .send({ state: 'cancelled' }),
    ]);
    expect(tourCancel.status).toBe(201);
    expect([201, 409]).toContain(regCancel.status);
    const tournamentCancelWinner: 'registration' | 'cancel' =
      regCancel.status === 201 ? 'registration' : 'cancel';
    const activeAfter = await sql`
      SELECT id FROM registration_players
      WHERE tournament_id = ${cancelTour} AND active
    `;
    expect(activeAfter).toHaveLength(0);
    const liveRegs = await sql`
      SELECT id FROM registrations
      WHERE tournament_id = ${cancelTour} AND state <> 'cancelled'
    `;
    expect(liveRegs).toHaveLength(0);
    const [tourState] = await sql<{ state: string }[]>`
      SELECT state FROM tournaments WHERE id = ${cancelTour}
    `;
    expect(tourState?.state).toBe('cancelled');

    const idemPlayer = await makePlayer(`id${round}`);
    const idemTour = await openTournament({
      teamSize: 1,
      capacity: 4,
      name: `Idem ${round} ${randomUUID().slice(0, 8)}`,
    });
    const idemResults = await Promise.all(
      Array.from({ length: 8 }, () =>
        register(idemPlayer, idemTour, {}, `same-key-${round}`),
      ),
    );
    expect(idemResults.every((r) => r.status === 201)).toBe(true);
    const ids = new Set(idemResults.map((r) => r.body.id));
    expect(ids.size).toBe(1);
    const idemRows = await sql`
      SELECT id FROM registrations WHERE tournament_id = ${idemTour}
    `;
    expect(idemRows).toHaveLength(1);
    const [idemSlots] = await sql<{ slots_taken: number }[]>`
      SELECT slots_taken FROM tournaments WHERE id = ${idemTour}
    `;
    expect(idemSlots?.slots_taken).toBe(1);
    return { removalWinner, tournamentCancelWinner };
  }

  it('public list hides drafts from non-admins', async () => {
    const created = await request(app.getHttpServer())
      .post('/api/v1/admin/tournaments')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({
        gameId: bgmiId,
        name: `Draft ${randomUUID().slice(0, 8)}`,
        teamSize: 1,
        capacity: 2,
        ...window(),
      })
      .expect(201);
    const publicList = await request(app.getHttpServer())
      .get('/api/v1/tournaments')
      .expect(200);
    expect(publicList.body.find((t: { id: string }) => t.id === created.body.id)).toBeUndefined();
    await request(app.getHttpServer())
      .get(`/api/v1/tournaments/${created.body.id}`)
      .expect(404);
    const adminList = await request(app.getHttpServer())
      .get('/api/v1/tournaments')
      .set('Authorization', `Bearer ${admin.token}`)
      .expect(200);
    expect(adminList.body.find((t: { id: string }) => t.id === created.body.id)).toBeDefined();
  });

  it('runs registration concurrency checks 20 times', async () => {
    const removal = { registration: 0, removal: 0 };
    const tournamentCancel = { registration: 0, cancel: 0 };
    for (let round = 1; round <= 20; round += 1) {
      const result = await runConcurrencySuite(round);
      removal[result.removalWinner] += 1;
      tournamentCancel[result.tournamentCancelWinner] += 1;
    }
    // Printed so the run report can quote winner counts.
    console.log(
      JSON.stringify({
        rounds: 20,
        removalRace: removal,
        tournamentCancelRace: tournamentCancel,
      }),
    );
    expect(removal.registration + removal.removal).toBe(20);
    expect(tournamentCancel.registration + tournamentCancel.cancel).toBe(20);
  });

  it('promotes the lowest waitlist_no on each confirmed cancellation', async () => {
    const teams = [];
    for (let i = 0; i < 4; i += 1) {
      teams.push(await makeDuoTeam(`w${i}${randomUUID().slice(0, 4)}`));
    }
    const tournamentId = await openTournament({
      teamSize: 2,
      capacity: 1,
      name: `Wait ${randomUUID().slice(0, 8)}`,
    });

    const regs: { id: string; teamId: string; state: string; waitlistNo: number | null; captain: Player }[] =
      [];
    for (const [i, team] of teams.entries()) {
      const res = await register(
        team.captain,
        tournamentId,
        { teamId: team.teamId },
        `wl-${tournamentId}-${i}`,
      );
      expect(res.status).toBe(201);
      regs.push({ ...res.body, captain: team.captain });
    }

    const confirmed = regs.find((r) => r.state === 'confirmed');
    const waitlisted = regs
      .filter((r) => r.state === 'waitlisted')
      .sort((a, b) => (a.waitlistNo ?? 0) - (b.waitlistNo ?? 0));
    expect(confirmed).toBeDefined();
    expect(waitlisted.map((r) => r.waitlistNo)).toEqual([1, 2, 3]);

    let currentConfirmed = confirmed!;
    for (const next of waitlisted) {
      await request(app.getHttpServer())
        .post(`/api/v1/registrations/${currentConfirmed.id}/cancel`)
        .set('Authorization', `Bearer ${currentConfirmed.captain.token}`)
        .set('Idempotency-Key', `wl-cancel-${currentConfirmed.id}`)
        .expect(200);

      const [promoted] = await sql<
        { id: string; team_id: string; state: string; waitlist_no: number | null }[]
      >`
        SELECT id, team_id, state, waitlist_no
        FROM registrations
        WHERE tournament_id = ${tournamentId} AND state = 'confirmed'
      `;
      expect(promoted?.id).toBe(next.id);
      expect(promoted?.team_id).toBe(next.teamId);

      const stillWaiting = await sql<{ waitlist_no: number }[]>`
        SELECT waitlist_no FROM registrations
        WHERE tournament_id = ${tournamentId} AND state = 'waitlisted'
        ORDER BY waitlist_no
      `;
      expect(stillWaiting.map((r) => r.waitlist_no)).toEqual(
        waitlisted
          .filter((r) => (r.waitlistNo ?? 0) > (next.waitlistNo ?? 0))
          .map((r) => r.waitlistNo),
      );

      currentConfirmed = next;
    }
  });

  it('forces removal before registration', async () => {
    const team = await makeDuoTeam(`rf${randomUUID().slice(0, 4)}`);
    const tournamentId = await openTournament({
      teamSize: 2,
      capacity: 4,
      name: `RmFirst ${randomUUID().slice(0, 8)}`,
    });
    await request(app.getHttpServer())
      .delete(`/api/v1/teams/${team.teamId}/members/${team.member.id}`)
      .set('Authorization', `Bearer ${team.captain.token}`)
      .expect(204);
    const reg = await register(team.captain, tournamentId, { teamId: team.teamId }, 'rm-first');
    expect(reg.status).toBe(400);
    const players = await sql`
      SELECT id FROM registration_players
      WHERE tournament_id = ${tournamentId} AND active
    `;
    expect(players).toHaveLength(0);
  });

  it('forces registration before removal', async () => {
    const team = await makeDuoTeam(`gf${randomUUID().slice(0, 4)}`);
    const tournamentId = await openTournament({
      teamSize: 2,
      capacity: 4,
      name: `RegFirst ${randomUUID().slice(0, 8)}`,
    });
    const reg = await register(
      team.captain,
      tournamentId,
      { teamId: team.teamId },
      'reg-first',
    );
    expect(reg.status).toBe(201);
    await request(app.getHttpServer())
      .delete(`/api/v1/teams/${team.teamId}/members/${team.member.id}`)
      .set('Authorization', `Bearer ${team.captain.token}`)
      .expect(204);
    const players = await sql<{ user_id: string }[]>`
      SELECT user_id FROM registration_players
      WHERE tournament_id = ${tournamentId} AND active
    `;
    expect(players.map((r) => r.user_id).sort()).toEqual(
      [team.captain.id, team.member.id].sort(),
    );
  });

  it('forces tournament cancel before registration', async () => {
    const player = await makePlayer(`cf${randomUUID().slice(0, 4)}`);
    const tournamentId = await openTournament({
      teamSize: 1,
      capacity: 4,
      name: `CxFirst ${randomUUID().slice(0, 8)}`,
    });
    await request(app.getHttpServer())
      .post(`/api/v1/admin/tournaments/${tournamentId}/state`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ state: 'cancelled' })
      .expect(201);
    const reg = await register(player, tournamentId, {}, 'cx-first');
    expect(reg.status).toBe(409);
    const players = await sql`
      SELECT id FROM registration_players
      WHERE tournament_id = ${tournamentId} AND active
    `;
    expect(players).toHaveLength(0);
  });

  it('forces registration before tournament cancel', async () => {
    const player = await makePlayer(`regcx${randomUUID().slice(0, 4)}`);
    const tournamentId = await openTournament({
      teamSize: 1,
      capacity: 4,
      name: `RegCx ${randomUUID().slice(0, 8)}`,
    });
    const reg = await register(player, tournamentId, {}, 'reg-cx');
    expect(reg.status).toBe(201);
    await request(app.getHttpServer())
      .post(`/api/v1/admin/tournaments/${tournamentId}/state`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ state: 'cancelled' })
      .expect(201);
    const players = await sql`
      SELECT id FROM registration_players
      WHERE tournament_id = ${tournamentId} AND active
    `;
    expect(players).toHaveLength(0);
    const live = await sql`
      SELECT id FROM registrations
      WHERE tournament_id = ${tournamentId} AND state <> 'cancelled'
    `;
    expect(live).toHaveLength(0);
  });

  it('does not reveal cancelled state to a non-captain', async () => {
    const captain = await makePlayer(`oc${randomUUID().slice(0, 4)}`);
    const other = await makePlayer(`oo${randomUUID().slice(0, 4)}`);
    const tournamentId = await openTournament({
      teamSize: 1,
      capacity: 2,
      name: `Own ${randomUUID().slice(0, 8)}`,
    });
    const reg = await register(captain, tournamentId, {}, `own-${tournamentId}`);
    expect(reg.status).toBe(201);
    await request(app.getHttpServer())
      .post(`/api/v1/registrations/${reg.body.id}/cancel`)
      .set('Authorization', `Bearer ${captain.token}`)
      .set('Idempotency-Key', `own-cancel-${reg.body.id}`)
      .expect(200);

    const res = await request(app.getHttpServer())
      .post(`/api/v1/registrations/${reg.body.id}/cancel`)
      .set('Authorization', `Bearer ${other.token}`)
      .set('Idempotency-Key', `other-cancel-${reg.body.id}`);
    expect(res.status).toBe(403);
    expect(res.body.message).toBe('Only the captain can cancel');
  });

  it('returns the team or player already registered message', async () => {
    const shared = await makePlayer(`us${randomUUID().slice(0, 4)}`);
    const teamA = await makeDuoTeam(`ua${randomUUID().slice(0, 3)}`);
    const teamB = await makeDuoTeam(`ub${randomUUID().slice(0, 3)}`);
    for (const team of [teamA, teamB]) {
      const invite = await request(app.getHttpServer())
        .post(`/api/v1/teams/${team.teamId}/invites`)
        .set('Authorization', `Bearer ${team.captain.token}`)
        .send({ username: shared.username })
        .expect(201);
      await request(app.getHttpServer())
        .post(`/api/v1/invites/${invite.body.id}/accept`)
        .set('Authorization', `Bearer ${shared.token}`)
        .expect(201);
      await request(app.getHttpServer())
        .delete(`/api/v1/teams/${team.teamId}/members/${team.member.id}`)
        .set('Authorization', `Bearer ${team.captain.token}`)
        .expect(204);
    }
    const tournamentId = await openTournament({
      teamSize: 2,
      capacity: 4,
      name: `Uniq ${randomUUID().slice(0, 8)}`,
    });
    const first = await register(
      teamA.captain,
      tournamentId,
      { teamId: teamA.teamId },
      `uniq-a-${tournamentId}`,
    );
    expect(first.status).toBe(201);
    const second = await register(
      teamB.captain,
      tournamentId,
      { teamId: teamB.teamId },
      `uniq-b-${tournamentId}`,
    );
    expect(second.status).toBe(409);
    expect(second.body.message).toBe('This team or player is already registered');
  });

  it('returns 503 BUSY on lock timeout and accepts the same Idempotency-Key retry', async () => {
    const player = await makePlayer(`bz${randomUUID().slice(0, 4)}`);
    const tournamentId = await openTournament({
      teamSize: 1,
      capacity: 2,
      name: `Busy ${randomUUID().slice(0, 8)}`,
    });
    const holder = createSql(
      process.env.DATABASE_URL ?? 'postgres://arena:arena@localhost:55432/arena',
      1,
    );
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let locked!: () => void;
    const ready = new Promise<void>((resolve) => {
      locked = resolve;
    });
    const locking = holder.begin(async (tx) => {
      await tx`SELECT id FROM tournaments WHERE id = ${tournamentId} FOR UPDATE`;
      locked();
      await held;
    });
    await ready;

    const key = `busy-${tournamentId}`;
    const blocked = await register(player, tournamentId, {}, key);
    expect(blocked.status).toBe(503);
    expect(blocked.body.code).toBe('BUSY');

    release();
    await locking;
    await holder.end({ timeout: 5 });

    const retry = await register(player, tournamentId, {}, key);
    expect(retry.status).toBe(201);
  });

  it('locks the tournament row before PATCH checks state', async () => {
    const tournamentId = await openTournament({
      teamSize: 1,
      capacity: 2,
      name: `Patch ${randomUUID().slice(0, 8)}`,
    });
    const holder = createSql(
      process.env.DATABASE_URL ?? 'postgres://arena:arena@localhost:55432/arena',
      1,
    );
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let locked!: () => void;
    const ready = new Promise<void>((resolve) => {
      locked = resolve;
    });
    const locking = holder.begin(async (tx) => {
      await tx`SELECT id FROM tournaments WHERE id = ${tournamentId} FOR UPDATE`;
      locked();
      await held;
      await tx`UPDATE tournaments SET state = 'cancelled', slots_taken = 0 WHERE id = ${tournamentId}`;
    });
    await ready;

    const patchPromise = request(app.getHttpServer())
      .patch(`/api/v1/admin/tournaments/${tournamentId}`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ name: 'Should Fail' });

    const started = Date.now();
    while (Date.now() - started < 4000) {
      const waiting = await sql`SELECT 1 FROM pg_locks WHERE NOT granted LIMIT 1`;
      if (waiting.length > 0) {
        break;
      }
    }

    release();
    await locking;
    await holder.end({ timeout: 5 });

    const patched = await patchPromise;
    expect(patched.status).toBe(400);
    expect(patched.body.message).toBe('Cancelled tournaments cannot be edited');
  });
});
