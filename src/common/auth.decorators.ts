import { createParamDecorator, ExecutionContext, SetMetadata } from '@nestjs/common';
import { Request } from 'express';

export const IS_PUBLIC_KEY = 'isPublic';
export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);

export const ALLOW_UNONBOARDED_KEY = 'allowUnonboarded';
export const AllowUnonboarded = () => SetMetadata(ALLOW_UNONBOARDED_KEY, true);

export type AuthUser = {
  id: string;
  username: string;
  dob: string;
  role: 'player' | 'admin';
  university: string | null;
  location: string | null;
  email?: string | null;
};

export type AuthedRequest = Request & {
  authUserId: string;
  authEmail?: string | null;
  user?: AuthUser;
};

export const CurrentUser = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): AuthUser => {
    const req = ctx.switchToHttp().getRequest<AuthedRequest>();
    if (!req.user) {
      throw new Error('CurrentUser used on a route without an onboarded user');
    }
    return req.user;
  },
);

export const CurrentUserId = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): string => {
    return ctx.switchToHttp().getRequest<AuthedRequest>().authUserId;
  },
);

export const OptionalUser = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): AuthUser | undefined => {
    return ctx.switchToHttp().getRequest<AuthedRequest>().user;
  },
);
