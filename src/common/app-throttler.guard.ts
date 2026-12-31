import { Injectable } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';
import { AuthedRequest } from './auth.decorators';

@Injectable()
export class AppThrottlerGuard extends ThrottlerGuard {
  protected async getTracker(req: Record<string, unknown>): Promise<string> {
    const request = req as unknown as AuthedRequest;
    if (request.authUserId) {
      return `user:${request.authUserId}`;
    }
    return `ip:${request.ip ?? 'unknown'}`;
  }
}
