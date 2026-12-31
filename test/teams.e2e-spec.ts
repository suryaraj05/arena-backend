import { randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { createSql } from '../src/db/sql';
import { createTestApp } from './create-app';
import { startTestJwks, TestJwks } from './jwks';

describe('teams and invites', () => {
  let jwks: TestJwks;
  let app: INestApplication;
  let bgmiId: string;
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
  });

  afterAll(async () => {
    if (createdIds.length > 0) {
      await sql`DELETE FROM team_invites WHERE team_id IN (SELECT id FROM teams WHERE captain_id = ANY(${createdIds}))`;
      await sql`DELETE FROM team_members WHERE user_id = ANY(${createdIds})`;
      await sql`DELETE FROM teams WHERE captain_id = ANY(${createdIds})`;
      await sql`DELETE FROM game_profiles WHERE user_id = ANY(${createdIds})`;
      await sql`DELETE FROM users WHERE id = ANY(${createdIds})`;
    }
    await sql.end({ timeout: 5 });
    await app.close();
    await jwks.close();
  });

  async function makePlayer(prefix: string) {
    const id = randomUUID();
    createdIds.push(id);
    const username = `${prefix}_${id.slice(0, 8)}`;
    const token = await jwks.sign({ sub: id });
    await request(app.getHttpServer())
      .post('/api/v1/onboarding')
      .set('Authorization', `Bearer ${token}`)
      .send({ username, dob: '2000-01-01' })
      .expect(201);
    const uid = `${Date.now()}${Math.floor(Math.random() * 1000)}`.slice(-12);
    await request(app.getHttpServer())
      .put(`/api/v1/me/game-profiles/${bgmiId}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ ingameUid: uid.padStart(12, '8') })
      .expect(200);
    return { id, username, token };
  }

  async function createTeam(token: string, name: string) {
    const res = await request(app.getHttpServer())
      .post('/api/v1/teams')
      .set('Authorization', `Bearer ${token}`)
      .send({ gameId: bgmiId, name })
      .expect(201);
    return res.body as { id: string };
  }

  it('lets two accepts race for the last place and keeps the team at 4', async () => {
    const captain = await makePlayer('cap');
    const m2 = await makePlayer('m2');
    const m3 = await makePlayer('m3');
    const a = await makePlayer('a4');
    const b = await makePlayer('b4');
    const team = await createTeam(captain.token, `Race ${captain.id.slice(0, 8)}`);

    for (const player of [m2, m3]) {
      const invite = await request(app.getHttpServer())
        .post(`/api/v1/teams/${team.id}/invites`)
        .set('Authorization', `Bearer ${captain.token}`)
        .send({ username: player.username })
        .expect(201);
      await request(app.getHttpServer())
        .post(`/api/v1/invites/${invite.body.id}/accept`)
        .set('Authorization', `Bearer ${player.token}`)
        .expect(201);
    }

    const inviteA = await request(app.getHttpServer())
      .post(`/api/v1/teams/${team.id}/invites`)
      .set('Authorization', `Bearer ${captain.token}`)
      .send({ username: a.username })
      .expect(201);
    const inviteB = await request(app.getHttpServer())
      .post(`/api/v1/teams/${team.id}/invites`)
      .set('Authorization', `Bearer ${captain.token}`)
      .send({ username: b.username })
      .expect(201);

    const [resA, resB] = await Promise.all([
      request(app.getHttpServer())
        .post(`/api/v1/invites/${inviteA.body.id}/accept`)
        .set('Authorization', `Bearer ${a.token}`),
      request(app.getHttpServer())
        .post(`/api/v1/invites/${inviteB.body.id}/accept`)
        .set('Authorization', `Bearer ${b.token}`),
    ]);

    expect([resA.status, resB.status].sort()).toEqual([201, 409]);
    const members = await sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM team_members WHERE team_id = ${team.id}
    `;
    expect(members[0]?.n).toBe(4);
  });

  it('serializes accept racing cancel', async () => {
    const captain = await makePlayer('ccap');
    const invitee = await makePlayer('cinv');
    const team = await createTeam(captain.token, `Cancel ${captain.id.slice(0, 8)}`);
    const invite = await request(app.getHttpServer())
      .post(`/api/v1/teams/${team.id}/invites`)
      .set('Authorization', `Bearer ${captain.token}`)
      .send({ username: invitee.username })
      .expect(201);

    const [acceptRes, cancelRes] = await Promise.all([
      request(app.getHttpServer())
        .post(`/api/v1/invites/${invite.body.id}/accept`)
        .set('Authorization', `Bearer ${invitee.token}`),
      request(app.getHttpServer())
        .post(`/api/v1/invites/${invite.body.id}/cancel`)
        .set('Authorization', `Bearer ${captain.token}`),
    ]);

    const [row] = await sql<{ status: string }[]>`
      SELECT status FROM team_invites WHERE id = ${invite.body.id}
    `;
    const members = await sql<{ user_id: string }[]>`
      SELECT user_id FROM team_members WHERE team_id = ${team.id} AND user_id = ${invitee.id}
    `;

    if (row?.status === 'accepted') {
      expect(acceptRes.status).toBe(201);
      expect(cancelRes.status).toBe(409);
      expect(members).toHaveLength(1);
    } else {
      expect(row?.status).toBe('cancelled');
      expect(cancelRes.status).toBe(201);
      expect(acceptRes.status).toBe(409);
      expect(members).toHaveLength(0);
    }
  });

  it('blocks non-members from reading a team', async () => {
    const captain = await makePlayer('rcap');
    const stranger = await makePlayer('rstr');
    const team = await createTeam(captain.token, `Read ${captain.id.slice(0, 8)}`);
    await request(app.getHttpServer())
      .get(`/api/v1/teams/${team.id}`)
      .set('Authorization', `Bearer ${stranger.token}`)
      .expect(403);
  });

  it('blocks non-captains from inviting or removing', async () => {
    const captain = await makePlayer('ncap');
    const member = await makePlayer('nmem');
    const other = await makePlayer('noth');
    const team = await createTeam(captain.token, `Perm ${captain.id.slice(0, 8)}`);
    const invite = await request(app.getHttpServer())
      .post(`/api/v1/teams/${team.id}/invites`)
      .set('Authorization', `Bearer ${captain.token}`)
      .send({ username: member.username })
      .expect(201);
    await request(app.getHttpServer())
      .post(`/api/v1/invites/${invite.body.id}/accept`)
      .set('Authorization', `Bearer ${member.token}`)
      .expect(201);

    await request(app.getHttpServer())
      .post(`/api/v1/teams/${team.id}/invites`)
      .set('Authorization', `Bearer ${member.token}`)
      .send({ username: other.username })
      .expect(403);

    await request(app.getHttpServer())
      .delete(`/api/v1/teams/${team.id}/members/${member.id}`)
      .set('Authorization', `Bearer ${member.token}`)
      .expect(403);
  });

  it('does not allow the captain to leave', async () => {
    const captain = await makePlayer('lcap');
    const team = await createTeam(captain.token, `Leave ${captain.id.slice(0, 8)}`);
    await request(app.getHttpServer())
      .post(`/api/v1/teams/${team.id}/leave`)
      .set('Authorization', `Bearer ${captain.token}`)
      .expect(403);
  });

  it('lets a removed player be invited again', async () => {
    const captain = await makePlayer('icap');
    const member = await makePlayer('imem');
    const team = await createTeam(captain.token, `Again ${captain.id.slice(0, 8)}`);
    const first = await request(app.getHttpServer())
      .post(`/api/v1/teams/${team.id}/invites`)
      .set('Authorization', `Bearer ${captain.token}`)
      .send({ username: member.username })
      .expect(201);
    await request(app.getHttpServer())
      .post(`/api/v1/invites/${first.body.id}/accept`)
      .set('Authorization', `Bearer ${member.token}`)
      .expect(201);
    await request(app.getHttpServer())
      .delete(`/api/v1/teams/${team.id}/members/${member.id}`)
      .set('Authorization', `Bearer ${captain.token}`)
      .expect(204);

    const second = await request(app.getHttpServer())
      .post(`/api/v1/teams/${team.id}/invites`)
      .set('Authorization', `Bearer ${captain.token}`)
      .send({ username: member.username })
      .expect(201);
    await request(app.getHttpServer())
      .post(`/api/v1/invites/${second.body.id}/accept`)
      .set('Authorization', `Bearer ${member.token}`)
      .expect(201);
  });
});
