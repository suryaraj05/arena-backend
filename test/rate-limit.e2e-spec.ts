import { randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { createSql } from '../src/db/sql';
import { createTestApp } from './create-app';
import { startTestJwks, TestJwks } from './jwks';

describe('rate limit', () => {
  let jwks: TestJwks;
  let app: INestApplication;
  const sql = createSql(
    process.env.DATABASE_URL ?? 'postgres://arena:arena@localhost:55432/arena',
    1,
  );
  const createdIds: string[] = [];
  const previousLimit = process.env.THROTTLE_LIMIT;
  const previousProxySecret = process.env.PROXY_SHARED_SECRET;
  const proxySecret = 'proxy-secret-for-tests-32chars!!';

  beforeAll(async () => {
    process.env.THROTTLE_LIMIT = '3';
    process.env.PROXY_SHARED_SECRET = proxySecret;
    jwks = await startTestJwks();
    process.env.AUTH_ISSUER = jwks.issuer;
    process.env.AUTH_AUDIENCE = jwks.audience;
    process.env.AUTH_JWKS_URL = jwks.jwksUrl;
    app = await createTestApp();
  });

  afterAll(async () => {
    if (createdIds.length > 0) {
      await sql`DELETE FROM users WHERE id = ANY(${createdIds})`;
    }
    await sql.end({ timeout: 5 });
    await app.close();
    await jwks.close();
    if (previousLimit === undefined) {
      delete process.env.THROTTLE_LIMIT;
    } else {
      process.env.THROTTLE_LIMIT = previousLimit;
    }
    if (previousProxySecret === undefined) {
      delete process.env.PROXY_SHARED_SECRET;
    } else {
      process.env.PROXY_SHARED_SECRET = previousProxySecret;
    }
  });

  async function onboard() {
    const id = randomUUID();
    createdIds.push(id);
    await sql`
      INSERT INTO users (id, username, dob)
      VALUES (${id}, ${`rl_${id.slice(0, 8)}`}, '2000-01-01')
    `;
    return jwks.sign({ sub: id });
  }

  it('limits authenticated callers by user id, not shared IP', async () => {
    const tokenA = await onboard();
    const tokenB = await onboard();

    for (let i = 0; i < 3; i += 1) {
      await request(app.getHttpServer())
        .get('/api/v1/me')
        .set('Authorization', `Bearer ${tokenA}`)
        .set('X-Forwarded-For', '203.0.113.10')
        .expect(200);
    }
    await request(app.getHttpServer())
      .get('/api/v1/me')
      .set('Authorization', `Bearer ${tokenA}`)
      .set('X-Forwarded-For', '203.0.113.10')
      .expect(429);

    await request(app.getHttpServer())
      .get('/api/v1/me')
      .set('Authorization', `Bearer ${tokenB}`)
      .set('X-Forwarded-For', '203.0.113.10')
      .expect(200);
  });

  it('limits anonymous callers by CF-Connecting-IP', async () => {
    for (let i = 0; i < 3; i += 1) {
      await request(app.getHttpServer())
        .get('/api/v1/games')
        .set('CF-Connecting-IP', '203.0.113.20')
        .set('X-Forwarded-For', '198.51.100.1')
        .expect(200);
    }
    await request(app.getHttpServer())
      .get('/api/v1/games')
      .set('CF-Connecting-IP', '203.0.113.20')
      .set('X-Forwarded-For', '198.51.100.99')
      .expect(429);

    await request(app.getHttpServer())
      .get('/api/v1/games')
      .set('CF-Connecting-IP', '203.0.113.21')
      .expect(200);
  });

  it('falls back to req.ip when CF-Connecting-IP is not a real address', async () => {
    for (let i = 0; i < 3; i += 1) {
      await request(app.getHttpServer())
        .get('/api/v1/games')
        .set('CF-Connecting-IP', 'not-an-ip')
        .set('X-Forwarded-For', '203.0.113.30')
        .expect(200);
    }
    await request(app.getHttpServer())
      .get('/api/v1/games')
      .set('CF-Connecting-IP', 'not-an-ip')
      .set('X-Forwarded-For', '203.0.113.30')
      .expect(429);
  });

  it('ignores a forwarded client IP when the proxy secret is missing', async () => {
    for (let i = 0; i < 3; i += 1) {
      await request(app.getHttpServer())
        .get('/api/v1/games')
        .set('CF-Connecting-IP', '203.0.113.40')
        .set('X-Arena-Client-IP', `198.51.100.${40 + i}`)
        .expect(200);
    }
    await request(app.getHttpServer())
      .get('/api/v1/games')
      .set('CF-Connecting-IP', '203.0.113.40')
      .set('X-Arena-Client-IP', '198.51.100.49')
      .expect(429);
  });

  it('ignores a forwarded client IP when the proxy secret is wrong', async () => {
    for (let i = 0; i < 3; i += 1) {
      await request(app.getHttpServer())
        .get('/api/v1/games')
        .set('CF-Connecting-IP', '203.0.113.41')
        .set('X-Arena-Client-IP', `198.51.100.${50 + i}`)
        .set('X-Arena-Proxy-Secret', 'wrong-secret-value-32-characters!')
        .expect(200);
    }
    await request(app.getHttpServer())
      .get('/api/v1/games')
      .set('CF-Connecting-IP', '203.0.113.41')
      .set('X-Arena-Client-IP', '198.51.100.59')
      .set('X-Arena-Proxy-Secret', 'wrong-secret-value-32-characters!')
      .expect(429);
  });

  it('does not throw when the proxy secret has the wrong length', async () => {
    await request(app.getHttpServer())
      .get('/api/v1/games')
      .set('CF-Connecting-IP', '203.0.113.42')
      .set('X-Arena-Client-IP', '198.51.100.60')
      .set('X-Arena-Proxy-Secret', 'short')
      .expect(200);
  });

  it('falls back to CF-Connecting-IP when the secret is valid but the IP is not', async () => {
    for (let i = 0; i < 3; i += 1) {
      await request(app.getHttpServer())
        .get('/api/v1/games')
        .set('CF-Connecting-IP', '203.0.113.43')
        .set('X-Arena-Client-IP', 'not-an-ip')
        .set('X-Arena-Proxy-Secret', proxySecret)
        .expect(200);
    }
    await request(app.getHttpServer())
      .get('/api/v1/games')
      .set('CF-Connecting-IP', '203.0.113.43')
      .set('X-Arena-Client-IP', 'still-not-an-ip')
      .set('X-Arena-Proxy-Secret', proxySecret)
      .expect(429);
  });

  it('limits anonymous callers by forwarded IP when the proxy secret is valid', async () => {
    for (let i = 0; i < 3; i += 1) {
      await request(app.getHttpServer())
        .get('/api/v1/games')
        .set('CF-Connecting-IP', '203.0.113.44')
        .set('X-Arena-Client-IP', '198.51.100.70')
        .set('X-Arena-Proxy-Secret', proxySecret)
        .expect(200);
    }
    await request(app.getHttpServer())
      .get('/api/v1/games')
      .set('CF-Connecting-IP', '203.0.113.45')
      .set('X-Arena-Client-IP', '198.51.100.70')
      .set('X-Arena-Proxy-Secret', proxySecret)
      .expect(429);

    await request(app.getHttpServer())
      .get('/api/v1/games')
      .set('CF-Connecting-IP', '203.0.113.44')
      .set('X-Arena-Client-IP', '198.51.100.71')
      .set('X-Arena-Proxy-Secret', proxySecret)
      .expect(200);
  });

  it('groups anonymous IPv6 callers by /64', async () => {
    for (let i = 0; i < 3; i += 1) {
      await request(app.getHttpServer())
        .get('/api/v1/games')
        .set('CF-Connecting-IP', '2001:db8:1:2:aaaa::1')
        .expect(200);
    }
    await request(app.getHttpServer())
      .get('/api/v1/games')
      .set('CF-Connecting-IP', '2001:db8:1:2:bbbb::2')
      .expect(429);

    await request(app.getHttpServer())
      .get('/api/v1/games')
      .set('CF-Connecting-IP', '2001:db8:1:3::1')
      .expect(200);
  });

  it.each([
    'http://localhost:3002',
    'https://www.arenaapexx.in',
    'https://arenaapexx.in',
  ])('allows CORS from %s', async (origin) => {
    await request(app.getHttpServer())
      .options('/api/v1/games')
      .set('Origin', origin)
      .set('Access-Control-Request-Method', 'GET')
      .expect(204)
      .expect('Access-Control-Allow-Origin', origin);
  });
});
