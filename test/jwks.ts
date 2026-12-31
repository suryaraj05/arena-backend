import { createServer, Server } from 'node:http';
import { AddressInfo } from 'node:net';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';

export type TestJwks = {
  issuer: string;
  audience: string;
  jwksUrl: string;
  sign: (claims: {
    sub: string;
    email?: string;
    issuer?: string;
    audience?: string;
    expiresInSeconds?: number;
  }) => Promise<string>;
  close: () => Promise<void>;
};

export async function startTestJwks(): Promise<TestJwks> {
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const jwk = await exportJWK(publicKey);
  jwk.kid = 'test-key';
  jwk.use = 'sig';
  jwk.alg = 'RS256';

  const server: Server = createServer((_req, res) => {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ keys: [jwk] }));
  });

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const { port } = server.address() as AddressInfo;
  const issuer = 'http://arena.test/auth/v1';
  const audience = 'authenticated';

  return {
    issuer,
    audience,
    jwksUrl: `http://127.0.0.1:${port}/jwks.json`,
    sign: async ({ sub, email, issuer: iss, audience: aud, expiresInSeconds }) => {
      const now = Math.floor(Date.now() / 1000);
      return new SignJWT({ email: email ?? `${sub}@example.com` })
        .setProtectedHeader({ alg: 'RS256', kid: 'test-key' })
        .setSubject(sub)
        .setIssuer(iss ?? issuer)
        .setAudience(aud ?? audience)
        .setIssuedAt(now)
        .setExpirationTime(now + (expiresInSeconds ?? 3600))
        .sign(privateKey);
    },
    close: () =>
      new Promise((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}
