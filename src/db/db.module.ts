import { Global, Inject, Module, OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { drizzle, PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import { AppEnv } from '../config/env';
import * as schema from './schema';
import { createSql, SqlClient } from './sql';

export const SQL = 'SQL';
export const HEALTH_SQL = 'HEALTH_SQL';
export const DRIZZLE = 'DRIZZLE';

export type Database = PostgresJsDatabase<typeof schema>;

@Global()
@Module({
  providers: [
    {
      provide: SQL,
      inject: [ConfigService],
      useFactory: (config: ConfigService<AppEnv, true>) =>
        createSql(
          config.get('databaseUrl', { infer: true }),
          Number(process.env.DB_POOL_MAX ?? 5),
        ),
    },
    {
      provide: HEALTH_SQL,
      inject: [ConfigService],
      useFactory: (config: ConfigService<AppEnv, true>) =>
        createSql(config.get('databaseUrl', { infer: true }), 1),
    },
    {
      provide: DRIZZLE,
      inject: [SQL],
      useFactory: (client: SqlClient) => drizzle(client, { schema }),
    },
  ],
  exports: [SQL, HEALTH_SQL, DRIZZLE],
})
export class DbModule implements OnApplicationShutdown {
  constructor(
    @Inject(SQL) private readonly sql: SqlClient,
    @Inject(HEALTH_SQL) private readonly healthSql: SqlClient,
  ) {}

  async onApplicationShutdown(): Promise<void> {
    await Promise.all([
      this.sql.end({ timeout: 5 }),
      this.healthSql.end({ timeout: 5 }),
    ]);
  }
}
