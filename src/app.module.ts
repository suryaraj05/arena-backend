import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { ThrottlerModule } from '@nestjs/throttler';
import { AuthGuard } from './auth/auth.guard';
import { AuthModule } from './auth/auth.module';
import { OptionalAuthMiddleware } from './auth/optional-auth.middleware';
import { ApiExceptionFilter } from './common/api-exception.filter';
import { AppThrottlerGuard } from './common/app-throttler.guard';
import { loadEnv } from './config/env';
import { DbModule } from './db/db.module';
import { GamesModule } from './games/games.module';
import { HealthController } from './health/health.controller';
import { TeamsModule } from './teams/teams.module';
import { TournamentsModule } from './tournaments/tournaments.module';
import { UsersModule } from './users/users.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      load: [() => loadEnv()],
    }),
    ThrottlerModule.forRootAsync({
      useFactory: () => {
        const testLimit = process.env.THROTTLE_LIMIT
          ? Number(process.env.THROTTLE_LIMIT)
          : process.env.NODE_ENV === 'test'
            ? 1000
            : undefined;
        return {
          throttlers: [
            {
              name: 'anon',
              ttl: 60_000,
              limit: testLimit ?? 600,
              skipIf: (context) =>
                Boolean(
                  context.switchToHttp().getRequest<{ authUserId?: string }>()
                    .authUserId,
                ),
            },
            {
              name: 'user',
              ttl: 60_000,
              limit: testLimit ?? 120,
              skipIf: (context) =>
                !context.switchToHttp().getRequest<{ authUserId?: string }>()
                  .authUserId,
            },
          ],
        };
      },
    }),
    DbModule,
    AuthModule,
    UsersModule,
    GamesModule,
    TeamsModule,
    TournamentsModule,
  ],
  controllers: [HealthController],
  providers: [
    { provide: APP_FILTER, useClass: ApiExceptionFilter },
    { provide: APP_GUARD, useClass: AppThrottlerGuard },
    { provide: APP_GUARD, useClass: AuthGuard },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(OptionalAuthMiddleware).forRoutes('*');
  }
}
