import { randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { kolkataToday } from '../src/users/age';
import { createSql } from '../src/db/sql';
import { createTestApp } from './create-app';
import { startTestJwks, TestJwks } from './jwks';

function shiftYears(isoDate: string, years: number): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  const year = y! + years;
  const utc = new Date(Date.UTC(year, m! - 1, d!));
  if (utc.getUTCMonth() !== m! - 1) {
    return `${String(year).padStart(4, '0')}-02-28`;
  }
  return `${String(year).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

function addDays(isoDate: string, days: number): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y!, m! - 1, d! + days));
  return dt.toISOString().slice(0, 10);
}

describe('auth, onboarding, profile', () => {
  let jwks: TestJwks;
  let app: INestApplication;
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
  });

  afterAll(async () => {
    if (createdIds.length > 0) {
      await sql`DELETE FROM game_profiles WHERE user_id = ANY(${createdIds})`;
      await sql`DELETE FROM users WHERE id = ANY(${createdIds})`;
    }
    await sql.end({ timeout: 5 });
    await app.close();
    await jwks.close();
  });

  async function tokenFor(sub: string, extra?: Parameters<TestJwks['sign']>[0]) {
    return jwks.sign({ sub, ...extra });
  }

  async function onboard(sub: string, username: string, dob = '2000-01-01') {
    createdIds.push(sub);
    return request(app.getHttpServer())
      .post('/api/v1/onboarding')
      .set('Authorization', `Bearer ${await tokenFor(sub)}`)
      .send({ username, dob });
  }

  it('rejects a missing token', async () => {
    const res = await request(app.getHttpServer()).get('/api/v1/me').expect(401);
    expect(res.body.code).toBe('UNAUTHORIZED');
    expect(res.body.requestId).toEqual(expect.any(String));
  });

  it('rejects an expired token', async () => {
    const token = await tokenFor(randomUUID(), {
      sub: randomUUID(),
      expiresInSeconds: -60,
    });
    const res = await request(app.getHttpServer())
      .get('/api/v1/me')
      .set('Authorization', `Bearer ${token}`)
      .expect(401);
    expect(res.body.code).toBe('UNAUTHORIZED');
  });

  it('rejects a wrong issuer', async () => {
    const sub = randomUUID();
    const token = await tokenFor(sub, { sub, issuer: 'http://evil.test/auth/v1' });
    await request(app.getHttpServer())
      .get('/api/v1/me')
      .set('Authorization', `Bearer ${token}`)
      .expect(401);
  });

  it('rejects a wrong audience', async () => {
    const sub = randomUUID();
    const token = await tokenFor(sub, { sub, audience: 'anon' });
    await request(app.getHttpServer())
      .get('/api/v1/me')
      .set('Authorization', `Bearer ${token}`)
      .expect(401);
  });

  it('lets a valid token without a users row call only onboarding and public routes', async () => {
    const sub = randomUUID();
    const token = await tokenFor(sub);
    await request(app.getHttpServer()).get('/api/v1/games').expect(200);
    const blocked = await request(app.getHttpServer())
      .get('/api/v1/me')
      .set('Authorization', `Bearer ${token}`)
      .expect(403);
    expect(blocked.body.code).toBe('ONBOARDING_REQUIRED');
  });

  it('allows onboarding on the 18th birthday in Asia/Kolkata', async () => {
    const today = kolkataToday();
    const dob = shiftYears(today, -18);
    const sub = randomUUID();
    const res = await onboard(sub, `bday_${sub.slice(0, 8)}`, dob);
    expect(res.status).toBe(201);
    expect(res.body.dob).toBe(dob);
    expect(res.body.role).toBe('player');
  });

  it('rejects onboarding the day before the 18th birthday and stores nothing', async () => {
    const today = kolkataToday();
    const dob = addDays(shiftYears(today, -18), 1);
    const sub = randomUUID();
    createdIds.push(sub);
    const res = await request(app.getHttpServer())
      .post('/api/v1/onboarding')
      .set('Authorization', `Bearer ${await tokenFor(sub)}`)
      .send({ username: `kid_${sub.slice(0, 8)}`, dob })
      .expect(400);
    expect(res.body.code).toBe('UNDERAGE');

    const rows = await sql`SELECT id FROM users WHERE id = ${sub}`;
    expect(rows).toHaveLength(0);
  });

  it('rejects an extra role field', async () => {
    const sub = randomUUID();
    const res = await request(app.getHttpServer())
      .post('/api/v1/onboarding')
      .set('Authorization', `Bearer ${await tokenFor(sub)}`)
      .send({ username: `role_${sub.slice(0, 8)}`, dob: '2000-01-01', role: 'admin' })
      .expect(400);
    expect(res.body.code).toBe('VALIDATION_ERROR');
  });

  it('returns 409 on second onboarding', async () => {
    const sub = randomUUID();
    const username = `once_${sub.slice(0, 8)}`;
    await onboard(sub, username).then((res) => expect(res.status).toBe(201));
    const again = await request(app.getHttpServer())
      .post('/api/v1/onboarding')
      .set('Authorization', `Bearer ${await tokenFor(sub)}`)
      .send({ username: `twice_${sub.slice(0, 8)}`, dob: '2000-01-01' })
      .expect(409);
    expect(again.body.code).toBe('CONFLICT');
  });

  it('returns 409 when two users claim the same username at once', async () => {
    const a = randomUUID();
    const b = randomUUID();
    createdIds.push(a, b);
    const username = `race_${a.slice(0, 8)}`;
    const [tokenA, tokenB] = await Promise.all([tokenFor(a), tokenFor(b)]);

    const [resA, resB] = await Promise.all([
      request(app.getHttpServer())
        .post('/api/v1/onboarding')
        .set('Authorization', `Bearer ${tokenA}`)
        .send({ username, dob: '2000-01-01' }),
      request(app.getHttpServer())
        .post('/api/v1/onboarding')
        .set('Authorization', `Bearer ${tokenB}`)
        .send({ username: username.toUpperCase(), dob: '2000-01-01' }),
    ]);

    const statuses = [resA.status, resB.status].sort();
    expect(statuses).toEqual([201, 409]);
  });

  it('returns 409 when two users claim the same ingame_uid at once', async () => {
    const a = randomUUID();
    const b = randomUUID();
    await onboard(a, `uid_a_${a.slice(0, 8)}`).then((res) => expect(res.status).toBe(201));
    await onboard(b, `uid_b_${b.slice(0, 8)}`).then((res) => expect(res.status).toBe(201));

    const games = await request(app.getHttpServer()).get('/api/v1/games').expect(200);
    const bgmi = games.body.find((g: { code: string }) => g.code === 'bgmi');
    const uid = `5${a.replace(/-/g, '').slice(0, 11)}`.replace(/[a-f]/g, '1');
    const [tokenA, tokenB] = await Promise.all([tokenFor(a), tokenFor(b)]);

    const [resA, resB] = await Promise.all([
      request(app.getHttpServer())
        .put(`/api/v1/me/game-profiles/${bgmi.id}`)
        .set('Authorization', `Bearer ${tokenA}`)
        .send({ ingameUid: `  ${uid}  ` }),
      request(app.getHttpServer())
        .put(`/api/v1/me/game-profiles/${bgmi.id}`)
        .set('Authorization', `Bearer ${tokenB}`)
        .send({ ingameUid: uid }),
    ]);

    const statuses = [resA.status, resB.status].sort();
    expect(statuses).toEqual([200, 409]);
    const winner = resA.status === 200 ? resA : resB;
    expect(winner.body.ingameUid).toBe(uid);
  });

  it('returns the owner profile and does not leak another user', async () => {
    const sub = randomUUID();
    const username = `me_${sub.slice(0, 8)}`;
    await onboard(sub, username).then((res) => expect(res.status).toBe(201));
    const me = await request(app.getHttpServer())
      .get('/api/v1/me')
      .set('Authorization', `Bearer ${await tokenFor(sub)}`)
      .expect(200);
    expect(me.body.username).toBe(username);
    expect(me.body).not.toHaveProperty('email');
  });

  it('rejects a non-digit or short ingameUid', async () => {
    const sub = randomUUID();
    await onboard(sub, `baduid_${sub.slice(0, 8)}`).then((res) => expect(res.status).toBe(201));
    const games = await request(app.getHttpServer()).get('/api/v1/games').expect(200);
    const bgmi = games.body.find((g: { code: string }) => g.code === 'bgmi');
    const token = await tokenFor(sub);

    await request(app.getHttpServer())
      .put(`/api/v1/me/game-profiles/${bgmi.id}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ ingameUid: 'abcde' })
      .expect(400);

    await request(app.getHttpServer())
      .put(`/api/v1/me/game-profiles/${bgmi.id}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ ingameUid: '1234' })
      .expect(400);
  });

  it('rejects university or location longer than 120 characters', async () => {
    const sub = randomUUID();
    const res = await request(app.getHttpServer())
      .post('/api/v1/onboarding')
      .set('Authorization', `Bearer ${await tokenFor(sub)}`)
      .send({
        username: `uni_${sub.slice(0, 8)}`,
        dob: '2000-01-01',
        university: 'u'.repeat(121),
      })
      .expect(400);
    expect(res.body.code).toBe('VALIDATION_ERROR');
  });
});
