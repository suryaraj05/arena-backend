import { Global, Inject, Module, OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { drizzle, PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import { AppEnv } from '../config/env';
import * as schema from './schema';
import { createSql, SqlClient } from './sql';

export const SQL = 'SQL';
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
      provide: DRIZZLE,
      inject: [SQL],
      useFactory: (client: SqlClient) => drizzle(client, { schema }),
    },
  ],
  exports: [SQL, DRIZZLE],
})
export class DbModule implements OnApplicationShutdown {
  constructor(@Inject(SQL) private readonly sql: SqlClient) {}

  async onApplicationShutdown(): Promise<void> {
    await this.sql.end({ timeout: 5 });
  }
}
