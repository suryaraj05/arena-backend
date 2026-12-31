export type AppEnv = {
  nodeEnv: string;
  port: number;
  databaseUrl: string;
  databaseMigrateUrl: string;
  authIssuer: string;
  authAudience: string;
  authJwksUrl: string;
};

export function loadEnv(raw: NodeJS.ProcessEnv = process.env): AppEnv {
  const databaseUrl = required(raw, 'DATABASE_URL');
  const port = Number(raw.PORT ?? '3000');
  if (!Number.isInteger(port) || port <= 0) {
    throw new Error('PORT must be a positive integer');
  }

  const supabaseUrl = raw.SUPABASE_URL?.trim().replace(/\/$/, '');
  const authIssuer =
    raw.AUTH_ISSUER?.trim() || (supabaseUrl ? `${supabaseUrl}/auth/v1` : '');
  const authJwksUrl =
    raw.AUTH_JWKS_URL?.trim() ||
    (authIssuer ? `${authIssuer}/.well-known/jwks.json` : '');
  const authAudience = raw.AUTH_AUDIENCE?.trim() || 'authenticated';

  if (!authIssuer || !authJwksUrl) {
    throw new Error('Set SUPABASE_URL or AUTH_ISSUER and AUTH_JWKS_URL');
  }

  const proxySecret = raw.PROXY_SHARED_SECRET?.trim();
  if (proxySecret && proxySecret.length < 32) {
    throw new Error('PROXY_SHARED_SECRET must be at least 32 characters');
  }

  return {
    nodeEnv: raw.NODE_ENV ?? 'development',
    port,
    databaseUrl,
    databaseMigrateUrl: raw.DATABASE_MIGRATE_URL || databaseUrl,
    authIssuer,
    authAudience,
    authJwksUrl,
  };
}

function required(raw: NodeJS.ProcessEnv, key: string): string {
  const value = raw[key]?.trim();
  if (!value) {
    throw new Error(`Missing required env var ${key}`);
  }
  return value;
}
