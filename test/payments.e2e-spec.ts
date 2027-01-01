import { randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { createSql } from '../src/db/sql';
import { createTestApp } from './create-app';
import { startTestJwks, TestJwks } from './jwks';

describe('payment settings', () => {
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
    await sql`
      UPDATE payment_settings
      SET upi_id = NULL, payee_name = NULL, updated_at = now()
      WHERE id = true
    `;
    if (createdIds.length > 0) {
      await sql`DELETE FROM users WHERE id = ANY(${createdIds})`;
    }
    await sql.end({ timeout: 5 });
    await app.close();
    await jwks.close();
  });

  async function makeUser(role: 'player' | 'admin') {
    const id = randomUUID();
    createdIds.push(id);
    const username = `pay_${id.replace(/-/g, '').slice(0, 10)}`;
    await sql`
      INSERT INTO users (id, username, dob, role)
      VALUES (${id}, ${username}, '2000-01-01', ${role})
    `;
    return jwks.sign({ sub: id });
  }

  it('lets anyone read UPI details and only admin can save them', async () => {
    const empty = await request(app.getHttpServer()).get('/api/v1/payment-settings').expect(200);
    expect(empty.body.upiId).toBeNull();

    const playerToken = await makeUser('player');
    await request(app.getHttpServer())
      .put('/api/v1/admin/payment-settings')
      .set('Authorization', `Bearer ${playerToken}`)
      .send({ upiId: 'arena@upi', payeeName: 'Arena Apexx' })
      .expect(403);

    const adminToken = await makeUser('admin');
    const saved = await request(app.getHttpServer())
      .put('/api/v1/admin/payment-settings')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ upiId: 'arena@upi', payeeName: 'Arena Apexx' })
      .expect(200);
    expect(saved.body).toMatchObject({ upiId: 'arena@upi', payeeName: 'Arena Apexx' });

    const shown = await request(app.getHttpServer()).get('/api/v1/payment-settings').expect(200);
    expect(shown.body.upiId).toBe('arena@upi');
    expect(shown.body.payeeName).toBe('Arena Apexx');
  });
});
