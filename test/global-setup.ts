import { migrate } from '../src/db/migrate';

export default async function globalSetup(): Promise<void> {
  process.env.NODE_ENV = 'test';
  process.env.DATABASE_URL =
    process.env.DATABASE_URL ?? 'postgres://arena:arena@localhost:55432/arena';
  process.env.DATABASE_MIGRATE_URL =
    process.env.DATABASE_MIGRATE_URL ?? process.env.DATABASE_URL;
  await migrate(process.env.DATABASE_MIGRATE_URL);
}
