import { randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { createSql } from '../src/db/sql';
import { createTestApp } from './create-app';
import { startTestJwks, TestJwks } from './jwks';

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);

describe('payment proof', () => {
  let jwks: TestJwks;
  let app: INestApplication;
  let ffMaxId: string;
  let adminId: string;
  let adminToken: string;
  let leaderId: string;
  let leaderToken: string;
  let otherToken: string;
  const sql = createSql(
    process.env.DATABASE_URL ?? 'postgres://arena:arena@localhost:55432/arena',
    1,
  );
  const userIds: string[] = [];

  beforeAll(async () => {
    jwks = await startTestJwks();
    process.env.AUTH_ISSUER = jwks.issuer;
    process.env.AUTH_AUDIENCE = jwks.audience;
    process.env.AUTH_JWKS_URL = jwks.jwksUrl;
    app = await createTestApp();
    const games = await request(app.getHttpServer()).get('/api/v1/games').expect(200);
    ffMaxId = games.body.find((g: { code: string }) => g.code === 'ff_max').id;

    adminId = await makeUser('adm', true);
    leaderId = await makeUser('ldr', false);
    const otherId = await makeUser('oth', false);
    adminToken = await jwks.sign({ sub: adminId, email: 'admin@arena.test' });
    leaderToken = await jwks.sign({ sub: leaderId, email: 'leader@arena.test' });
    otherToken = await jwks.sign({ sub: otherId, email: 'other@arena.test' });
  });

  afterAll(async () => {
    if (userIds.length > 0) {
      await sql`DELETE FROM registration_players WHERE user_id = ANY(${userIds})
        OR registration_id IN (SELECT id FROM registrations WHERE captain_id = ANY(${userIds}))`;
      await sql`DELETE FROM idempotency_keys WHERE user_id = ANY(${userIds})`;
      await sql`DELETE FROM registrations WHERE captain_id = ANY(${userIds})`;
      await sql`DELETE FROM tournaments WHERE created_by = ANY(${userIds})`;
      await sql`DELETE FROM game_profiles WHERE user_id = ANY(${userIds})`;
      await sql`DELETE FROM users WHERE id = ANY(${userIds})`;
    }
    await sql.end({ timeout: 5 });
    await app.close();
    await jwks.close();
  });

  async function makeUser(prefix: string, admin: boolean): Promise<string> {
    const id = randomUUID();
    userIds.push(id);
    await sql`
      INSERT INTO users (id, username, dob, role)
      VALUES (${id}, ${`${prefix}_${id.replace(/-/g, '').slice(0, 10)}`}, '2000-01-01', ${admin ? 'admin' : 'player'})
    `;
    await sql`
      INSERT INTO game_profiles (user_id, game_id, ingame_uid)
      VALUES (${id}, ${ffMaxId}, ${String(300000 + userIds.length)})
    `;
    return id;
  }

  it('lets the captain attach a JPEG and the admin read it', async () => {
    const now = Date.now();
    const created = await request(app.getHttpServer())
      .post('/api/v1/admin/tournaments')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        gameId: ffMaxId,
        name: `Proof ${randomUUID().slice(0, 8)}`,
        teamSize: 4,
        capacity: 4,
        registrationMode: 'leader',
        regOpensAt: new Date(now - 60_000).toISOString(),
        regClosesAt: new Date(now + 60 * 60_000).toISOString(),
        startsAt: new Date(now + 2 * 60 * 60_000).toISOString(),
      })
      .expect(201);
    await request(app.getHttpServer())
      .post(`/api/v1/admin/tournaments/${created.body.id}/state`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ state: 'registration_open' })
      .expect(201);

    const registered = await request(app.getHttpServer())
      .post(`/api/v1/tournaments/${created.body.id}/registrations`)
      .set('Authorization', `Bearer ${leaderToken}`)
      .set('Idempotency-Key', `proof-${leaderId}`)
      .send({
        squadName: 'Proof Squad',
        leaderName: 'Leader',
        whatsapp: '9876543210',
        teammateUids: ['811111', '822222', '833333'],
        consent: true,
      })
      .expect(201);

    const missing = await request(app.getHttpServer())
      .get(`/api/v1/tournaments/${created.body.id}/registrations/me`)
      .set('Authorization', `Bearer ${leaderToken}`)
      .expect(200);
    expect(missing.body.hasPaymentProof).toBe(false);

    const badType = await request(app.getHttpServer())
      .post(`/api/v1/registrations/${registered.body.id}/payment-proof`)
      .set('Authorization', `Bearer ${leaderToken}`)
      .set('Content-Type', 'image/jpeg')
      .send(Buffer.from('not-an-image'));
    expect(badType.status).toBe(400);

    const stranger = await request(app.getHttpServer())
      .post(`/api/v1/registrations/${registered.body.id}/payment-proof`)
      .set('Authorization', `Bearer ${otherToken}`)
      .set('Content-Type', 'image/jpeg')
      .send(JPEG);
    expect(stranger.status).toBe(403);

    await request(app.getHttpServer())
      .post(`/api/v1/registrations/${registered.body.id}/payment-proof`)
      .set('Authorization', `Bearer ${leaderToken}`)
      .set('Content-Type', 'image/jpeg')
      .send(JPEG)
      .expect(201);

    const mine = await request(app.getHttpServer())
      .get(`/api/v1/tournaments/${created.body.id}/registrations/me`)
      .set('Authorization', `Bearer ${leaderToken}`)
      .expect(200);
    expect(mine.body.hasPaymentProof).toBe(true);

    const listed = await request(app.getHttpServer())
      .get(`/api/v1/admin/tournaments/${created.body.id}/registrations`)
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(listed.body[0].hasPaymentProof).toBe(true);

    const image = await request(app.getHttpServer())
      .get(`/api/v1/admin/registrations/${registered.body.id}/payment-proof`)
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(image.headers['content-type']).toMatch(/image\/jpeg/);
    expect(Buffer.from(image.body).subarray(0, 3)).toEqual(Buffer.from([0xff, 0xd8, 0xff]));
  });
});
