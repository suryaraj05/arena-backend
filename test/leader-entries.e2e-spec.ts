import { randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { createSql } from '../src/db/sql';
import { createTestApp } from './create-app';
import { startTestJwks, TestJwks } from './jwks';

type Player = { id: string; username: string; token: string; uid: string };

describe('leader-entry tournaments', () => {
  let jwks: TestJwks;
  let app: INestApplication;
  let ffMaxId: string;
  let admin: Player;
  let uidSeq = 10000;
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
    ffMaxId = games.body.find((g: { code: string }) => g.code === 'ff_max').id;
    admin = await makeLeader('adm');
    await sql`UPDATE users SET role = 'admin' WHERE id = ${admin.id}`;
  });

  afterAll(async () => {
    if (createdIds.length > 0) {
      await sql`DELETE FROM registration_results WHERE registration_id IN (
        SELECT id FROM registrations WHERE captain_id = ANY(${createdIds})
      )`;
      await sql`DELETE FROM tournament_rooms WHERE tournament_id IN (
        SELECT id FROM tournaments WHERE created_by = ${admin.id}
      )`;
      await sql`DELETE FROM tournament_announcements WHERE tournament_id IN (
        SELECT id FROM tournaments WHERE created_by = ${admin.id}
      )`;
      await sql`DELETE FROM registration_players WHERE tournament_id IN (
        SELECT id FROM tournaments WHERE created_by = ${admin.id}
      )`;
      await sql`DELETE FROM idempotency_keys WHERE user_id = ANY(${createdIds})`;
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

  async function makeLeader(prefix: string): Promise<Player> {
    const id = randomUUID();
    createdIds.push(id);
    const username = `${prefix}_${id.replace(/-/g, '').slice(0, 10)}`;
    await sql`
      INSERT INTO users (id, username, dob)
      VALUES (${id}, ${username}, '2000-01-01')
    `;
    const uid = String(200000 + uidSeq);
    uidSeq += 1;
    await sql`
      INSERT INTO game_profiles (user_id, game_id, ingame_uid)
      VALUES (${id}, ${ffMaxId}, ${uid})
    `;
    return { id, username, token: await jwks.sign({ sub: id }), uid };
  }

  function nextTeammates(): [string, string, string] {
    const a = String(800000 + uidSeq);
    uidSeq += 1;
    const b = String(800000 + uidSeq);
    uidSeq += 1;
    const c = String(800000 + uidSeq);
    uidSeq += 1;
    return [a, b, c];
  }

  function window() {
    const now = Date.now();
    return {
      regOpensAt: new Date(now - 60_000).toISOString(),
      regClosesAt: new Date(now + 60 * 60_000).toISOString(),
      startsAt: new Date(now + 2 * 60 * 60_000).toISOString(),
    };
  }

  async function openLeaderTournament(name: string, capacity: number) {
    const created = await request(app.getHttpServer())
      .post('/api/v1/admin/tournaments')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({
        gameId: ffMaxId,
        name,
        teamSize: 4,
        capacity,
        registrationMode: 'leader',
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

  function leaderBody(player: Player, squadName: string) {
    return {
      squadName,
      leaderName: player.username,
      whatsapp: '9876543210',
      teammateUids: nextTeammates(),
      consent: true,
    };
  }

  function register(player: Player, tournamentId: string, body: object, key: string) {
    return request(app.getHttpServer())
      .post(`/api/v1/tournaments/${tournamentId}/registrations`)
      .set('Authorization', `Bearer ${player.token}`)
      .set('Idempotency-Key', key)
      .send(body);
  }

  it('rejects team and solo registration on a leader-entry tournament', async () => {
    const tournamentId = await openLeaderTournament(`Mode ${randomUUID().slice(0, 8)}`, 4);
    const leader = await makeLeader('md');
    const solo = await register(leader, tournamentId, {}, `solo-${leader.id}`);
    expect(solo.status).toBe(400);

    const teamReg = await register(
      leader,
      tournamentId,
      { teamId: randomUUID() },
      `team-${leader.id}`,
    );
    expect(teamReg.status).toBe(400);
    expect(teamReg.body.message).toBe('This tournament uses leader registration');
  });

  it('cancelling pending or approved frees the slot and promotes waitlist to pending', async () => {
    const pendingTour = await openLeaderTournament(`Pend ${randomUUID().slice(0, 8)}`, 1);
    const first = await makeLeader('p1');
    const second = await makeLeader('p2');
    const a = await register(first, pendingTour, leaderBody(first, 'Alpha'), `p1-${first.id}`);
    const b = await register(second, pendingTour, leaderBody(second, 'Bravo'), `p2-${second.id}`);
    expect(a.body.state).toBe('pending');
    expect(b.body.state).toBe('waitlisted');

    await request(app.getHttpServer())
      .post(`/api/v1/registrations/${a.body.id}/cancel`)
      .set('Authorization', `Bearer ${first.token}`)
      .set('Idempotency-Key', `c-pend-${first.id}`)
      .expect(200);
    const [promotedPending] = await sql<{ state: string; slots_taken: number }[]>`
      SELECT r.state, t.slots_taken
      FROM registrations r
      JOIN tournaments t ON t.id = r.tournament_id
      WHERE r.id = ${b.body.id}
    `;
    expect(promotedPending?.state).toBe('pending');
    expect(promotedPending?.slots_taken).toBe(1);

    const approvedTour = await openLeaderTournament(`Appr ${randomUUID().slice(0, 8)}`, 1);
    const third = await makeLeader('a1');
    const fourth = await makeLeader('a2');
    const c = await register(third, approvedTour, leaderBody(third, 'Charlie'), `a1-${third.id}`);
    const d = await register(fourth, approvedTour, leaderBody(fourth, 'Delta'), `a2-${fourth.id}`);
    await request(app.getHttpServer())
      .post(`/api/v1/admin/registrations/${c.body.id}/approve`)
      .set('Authorization', `Bearer ${admin.token}`)
      .expect(201);
    await request(app.getHttpServer())
      .post(`/api/v1/registrations/${c.body.id}/cancel`)
      .set('Authorization', `Bearer ${third.token}`)
      .set('Idempotency-Key', `c-appr-${third.id}`)
      .expect(200);
    const [promotedApproved] = await sql<{ state: string; slots_taken: number }[]>`
      SELECT r.state, t.slots_taken
      FROM registrations r
      JOIN tournaments t ON t.id = r.tournament_id
      WHERE r.id = ${d.body.id}
    `;
    expect(promotedApproved?.state).toBe('pending');
    expect(promotedApproved?.slots_taken).toBe(1);
    const confirmed = await sql`
      SELECT id FROM registrations
      WHERE tournament_id IN (${pendingTour}, ${approvedTour}) AND state = 'confirmed'
    `;
    expect(confirmed).toHaveLength(0);
  });

  it('hides room details when the release time is empty', async () => {
    const tournamentId = await openLeaderTournament(`Room ${randomUUID().slice(0, 8)}`, 2);
    const leader = await makeLeader('rm');
    const entered = await register(
      leader,
      tournamentId,
      leaderBody(leader, 'RoomSquad'),
      `rm-${leader.id}`,
    );
    await request(app.getHttpServer())
      .post(`/api/v1/admin/registrations/${entered.body.id}/approve`)
      .set('Authorization', `Bearer ${admin.token}`)
      .expect(201);
    await request(app.getHttpServer())
      .patch(`/api/v1/admin/registrations/${entered.body.id}/lobby`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ lobby: 1 })
      .expect(200);
    await request(app.getHttpServer())
      .put(`/api/v1/admin/tournaments/${tournamentId}/rooms/qualifier/1`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ roomId: 'RID', roomPassword: 'PW' })
      .expect(200);

    const hidden = await request(app.getHttpServer())
      .get(`/api/v1/tournaments/${tournamentId}/room`)
      .set('Authorization', `Bearer ${leader.token}`)
      .expect(403);
    expect(hidden.body).not.toHaveProperty('roomId');
    expect(hidden.body).not.toHaveProperty('roomPassword');

    await request(app.getHttpServer())
      .patch(`/api/v1/admin/tournaments/${tournamentId}`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ roomDetailsReleaseAt: new Date(Date.now() - 1000).toISOString() })
      .expect(200);
    const shown = await request(app.getHttpServer())
      .get(`/api/v1/tournaments/${tournamentId}/room`)
      .set('Authorization', `Bearer ${leader.token}`)
      .expect(200);
    expect(shown.body.roomId).toBe('RID');
    expect(shown.body.roomPassword).toBe('PW');
  });

  it('runs 80 leader registrations and keeps exactly 60 slot holders, then scores the final', async () => {
    const tournamentId = await openLeaderTournament(`Race ${randomUUID().slice(0, 8)}`, 60);
    const leaders = await Promise.all(
      Array.from({ length: 80 }, (_, i) => makeLeader(`r${i}`)),
    );
    const bodies = leaders.map((player, i) => leaderBody(player, `Squad ${i}`));
    const results = await Promise.all(
      leaders.map((player, i) =>
        register(player, tournamentId, bodies[i]!, `race-${player.id}`),
      ),
    );
    expect(results.every((r) => r.status === 201)).toBe(true);
    const pending = results.filter((r) => r.body.state === 'pending');
    const waitlisted = results.filter((r) => r.body.state === 'waitlisted');
    expect(pending).toHaveLength(60);
    expect(waitlisted).toHaveLength(20);
    const [slots] = await sql<{ slots_taken: number }[]>`
      SELECT slots_taken FROM tournaments WHERE id = ${tournamentId}
    `;
    expect(slots?.slots_taken).toBe(60);
    const uids = await sql<{ ingame_uid: string }[]>`
      SELECT ingame_uid FROM registration_players
      WHERE tournament_id = ${tournamentId} AND active
    `;
    expect(uids).toHaveLength(320);
    expect(new Set(uids.map((row) => row.ingame_uid)).size).toBe(320);

    const holders = pending.map((row, i) => ({
      id: row.body.id as string,
      leader: leaders[results.indexOf(row)]!,
      squadName: `Squad ${results.indexOf(row)}`,
      slot: i,
    }));
    for (const holder of holders) {
      await request(app.getHttpServer())
        .post(`/api/v1/admin/registrations/${holder.id}/approve`)
        .set('Authorization', `Bearer ${admin.token}`)
        .expect(201);
      const lobby = Math.floor(holder.slot / 12) + 1;
      const placement = (holder.slot % 12) + 1;
      await request(app.getHttpServer())
        .patch(`/api/v1/admin/registrations/${holder.id}/lobby`)
        .set('Authorization', `Bearer ${admin.token}`)
        .send({ lobby })
        .expect(200);
      await request(app.getHttpServer())
        .patch(`/api/v1/admin/registrations/${holder.id}/result`)
        .set('Authorization', `Bearer ${admin.token}`)
        .send({ round: 'qualifier', placement, kills: lobby * 10 + (12 - placement) })
        .expect(200);
    }

    const board = await request(app.getHttpServer())
      .get(`/api/v1/tournaments/${tournamentId}/leaderboard`)
      .expect(200);
    expect(board.body.qualifier).toHaveLength(60);
    expect(board.body.qualifier[0].squadName).toEqual(expect.any(String));
    expect(board.body.qualifier[0]).not.toHaveProperty('leaderName');
    expect(JSON.stringify(board.body)).not.toMatch(/9876543210/);
    expect(JSON.stringify(board.body)).not.toMatch(/@example.com/);
    const firstPlace = board.body.qualifier.find(
      (row: { placement: number; lobby: number }) => row.placement === 1 && row.lobby === 1,
    );
    expect(firstPlace.points).toBe(12 + 21);
    expect(firstPlace.killPoints).toBe(21);

    const finalists = await request(app.getHttpServer())
      .post(`/api/v1/admin/tournaments/${tournamentId}/finalists`)
      .set('Authorization', `Bearer ${admin.token}`)
      .expect(201);
    expect(finalists.body.needsAdminDecision).toBe(false);
    expect(finalists.body.finalistIds).toHaveLength(12);

    const flagged = await sql<{ id: string }[]>`
      SELECT id FROM registrations WHERE tournament_id = ${tournamentId} AND finalist
    `;
    expect(flagged).toHaveLength(12);

    for (const [i, row] of flagged.entries()) {
      await request(app.getHttpServer())
        .patch(`/api/v1/admin/registrations/${row.id}/result`)
        .set('Authorization', `Bearer ${admin.token}`)
        .send({ round: 'final', placement: i + 1, kills: 3 })
        .expect(200);
    }
    const afterFinal = await request(app.getHttpServer())
      .get(`/api/v1/tournaments/${tournamentId}/leaderboard`)
      .expect(200);
    expect(afterFinal.body.final).toHaveLength(12);
    expect(afterFinal.body.final[0].squadName).toEqual(expect.any(String));

    await request(app.getHttpServer())
      .put(`/api/v1/admin/tournaments/${tournamentId}/rooms/final/1`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ roomId: 'FINAL', roomPassword: 'GO' })
      .expect(200);
    await request(app.getHttpServer())
      .patch(`/api/v1/admin/tournaments/${tournamentId}`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ roomDetailsReleaseAt: new Date(Date.now() - 1000).toISOString() })
      .expect(200);

    const finalistId = flagged[0]!.id;
    const [finalistReg] = await sql<{ captain_id: string }[]>`
      SELECT captain_id FROM registrations WHERE id = ${finalistId}
    `;
    const finalistPlayer = leaders.find((player) => player.id === finalistReg?.captain_id)!;
    const finalRoom = await request(app.getHttpServer())
      .get(`/api/v1/tournaments/${tournamentId}/room?round=final`)
      .set('Authorization', `Bearer ${finalistPlayer.token}`)
      .expect(200);
    expect(finalRoom.body.roomId).toBe('FINAL');

    const waitlistedLeader = leaders[results.findIndex((r) => r.body.state === 'waitlisted')]!;
    await request(app.getHttpServer())
      .get(`/api/v1/tournaments/${tournamentId}/room?round=final`)
      .set('Authorization', `Bearer ${waitlistedLeader.token}`)
      .expect(403);
  });
});
