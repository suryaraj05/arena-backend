import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { AppEnv } from '../config/env';

@Injectable()
export class JwtVerifier {
  private readonly issuer: string;
  private readonly audience: string;
  private readonly jwks: ReturnType<typeof createRemoteJWKSet>;

  constructor(config: ConfigService<AppEnv, true>) {
    this.issuer = config.get('authIssuer', { infer: true });
    this.audience = config.get('authAudience', { infer: true });
    this.jwks = createRemoteJWKSet(new URL(config.get('authJwksUrl', { infer: true })));
  }

  async verify(token: string): Promise<{ sub: string; email: string | null }> {
    try {
      const { payload } = await jwtVerify(token, this.jwks, {
        issuer: this.issuer,
        audience: this.audience,
      });
      if (typeof payload.sub !== 'string' || payload.sub.length === 0) {
        throw new UnauthorizedException({
          code: 'UNAUTHORIZED',
          message: 'Invalid token',
        });
      }
      return {
        sub: payload.sub,
        email: typeof payload.email === 'string' && payload.email.length > 0 ? payload.email : null,
      };
    } catch (err) {
      if (err instanceof UnauthorizedException) {
        throw err;
      }
      throw new UnauthorizedException({
        code: 'UNAUTHORIZED',
        message: 'Invalid token',
      });
    }
  }
}
