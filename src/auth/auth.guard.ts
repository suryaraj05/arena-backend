import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import {
  ALLOW_UNONBOARDED_KEY,
  AuthedRequest,
  IS_PUBLIC_KEY,
} from '../common/auth.decorators';

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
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
    if (!req.authUserId) {
      throw new UnauthorizedException({
        code: 'UNAUTHORIZED',
        message: 'Invalid token',
      });
    }
    if (req.user) {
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
