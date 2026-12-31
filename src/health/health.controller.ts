import { Controller, Get, Inject, ServiceUnavailableException } from '@nestjs/common';
import { ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { Public } from '../common/auth.decorators';
import { HEALTH_SQL } from '../db/db.module';
import { SqlClient } from '../db/sql';

@ApiTags('health')
@SkipThrottle()
@Controller('health')
export class HealthController {
  constructor(@Inject(HEALTH_SQL) private readonly sql: SqlClient) {}

  @Get()
  @Public()
  @ApiOkResponse({ description: 'Service and database are reachable' })
  async check(): Promise<{ status: 'ok' }> {
    try {
      await this.sql`SELECT 1`;
    } catch {
      throw new ServiceUnavailableException({
        code: 'UNAVAILABLE',
        message: 'Database unavailable',
      });
    }
    return { status: 'ok' };
  }
}
