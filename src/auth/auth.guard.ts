import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Inject,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { eq } from 'drizzle-orm';
import {
  ALLOW_UNONBOARDED_KEY,
  AuthedRequest,
  IS_PUBLIC_KEY,
} from '../common/auth.decorators';
import { DRIZZLE, Database } from '../db/db.module';
import { users } from '../db/schema';
import { JwtVerifier } from './jwt.verifier';

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly jwt: JwtVerifier,
    @Inject(DRIZZLE) private readonly db: Database,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) {
      return true;
    }

    const req = context.switchToHttp().getRequest<AuthedRequest>();
    const token = bearerToken(req.header('authorization'));
    if (!token) {
      throw new UnauthorizedException({
        code: 'UNAUTHORIZED',
        message: 'Missing bearer token',
      });
    }

    const userId = await this.jwt.verify(token);
    req.authUserId = userId;

    const [row] = await this.db
      .select()
      .from(users)
      .where(eq(users.id, userId))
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
      return true;
    }

    const allowUnonboarded = this.reflector.getAllAndOverride<boolean>(
      ALLOW_UNONBOARDED_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (allowUnonboarded) {
      return true;
    }

    throw new ForbiddenException({
      code: 'ONBOARDING_REQUIRED',
      message: 'Complete onboarding first',
    });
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
