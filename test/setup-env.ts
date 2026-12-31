process.env.NODE_ENV = 'test';
process.env.PORT = process.env.PORT ?? '3000';
process.env.DATABASE_URL =
  process.env.DATABASE_URL ?? 'postgres://arena:arena@localhost:55432/arena';
process.env.DATABASE_MIGRATE_URL =
  process.env.DATABASE_MIGRATE_URL ?? process.env.DATABASE_URL;
process.env.AUTH_ISSUER = process.env.AUTH_ISSUER ?? 'http://arena.test/auth/v1';
process.env.AUTH_AUDIENCE = process.env.AUTH_AUDIENCE ?? 'authenticated';
process.env.AUTH_JWKS_URL =
  process.env.AUTH_JWKS_URL ?? 'http://127.0.0.1:9/jwks.json';
process.env.DB_POOL_MAX = process.env.DB_POOL_MAX ?? '40';
