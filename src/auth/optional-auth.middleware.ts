import { Inject, Injectable, NestMiddleware } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { NextFunction, Response } from 'express';
import { AuthedRequest } from '../common/auth.decorators';
import { DRIZZLE, Database } from '../db/db.module';
import { users } from '../db/schema';
import { JwtVerifier } from './jwt.verifier';

@Injectable()
export class OptionalAuthMiddleware implements NestMiddleware {
  constructor(
    private readonly jwt: JwtVerifier,
    @Inject(DRIZZLE) private readonly db: Database,
  ) {}

  async use(req: AuthedRequest, _res: Response, next: NextFunction): Promise<void> {
    const token = bearerToken(req.header('authorization'));
    if (token) {
      try {
        req.authUserId = await this.jwt.verify(token);
      } catch {
        // Leave the caller anonymous for rate limiting; AuthGuard still rejects protected routes.
        next();
        return;
      }
      const [row] = await this.db
        .select()
        .from(users)
        .where(eq(users.id, req.authUserId))
        .limit(1);
      if (row) {
        req.user = {
          id: row.id,
          username: row.username,
          dob: row.dob,
          role: row.role,
          university: row.university,
          location: row.location,
        };
      }
    }
    next();
  }
}

function bearerToken(header: string | undefined): string | null {
  if (!header) {
    return null;
  }
  const [scheme, token] = header.split(' ');
  if (scheme !== 'Bearer' || !token) {
    return null;
  }
  return token;
}
