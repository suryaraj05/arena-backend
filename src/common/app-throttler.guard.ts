import { Injectable } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';
import { AuthedRequest } from './auth.decorators';
import { anonymousClientKey, trustedProxyClientIp } from './client-ip';

@Injectable()
export class AppThrottlerGuard extends ThrottlerGuard {
  protected async getTracker(req: Record<string, unknown>): Promise<string> {
    const request = req as unknown as AuthedRequest;
    if (request.authUserId) {
      return `user:${request.authUserId}`;
    }
    const proxied = trustedProxyClientIp(
      headerValue(request.headers?.['x-arena-proxy-secret']),
      headerValue(request.headers?.['x-arena-client-ip']),
      process.env.PROXY_SHARED_SECRET?.trim(),
    );
    const cf = headerValue(request.headers?.['cf-connecting-ip']);
    return `ip:${anonymousClientKey(proxied ?? cf, request.ip)}`;
  }
}

function headerValue(value: string | string[] | undefined): string | undefined {
  if (Array.isArray(value)) {
    return value[0];
  }
  return value;
}
