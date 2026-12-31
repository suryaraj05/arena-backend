import 'dotenv/config';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { createSql } from './sql';

export async function migrate(databaseUrl: string): Promise<void> {
  const sql = createSql(databaseUrl, 1);
  try {
    await sql`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        id text PRIMARY KEY,
        applied_at timestamptz NOT NULL DEFAULT now()
      )
    `;
    await sql`ALTER TABLE schema_migrations ENABLE ROW LEVEL SECURITY`;

    const dir = path.resolve(process.cwd(), 'drizzle');
    const files = (await readdir(dir))
      .filter((name) => name.endsWith('.sql'))
      .sort();

    for (const file of files) {
      const applied = await sql<{ id: string }[]>`
        SELECT id FROM schema_migrations WHERE id = ${file}
      `;
      if (applied.length > 0) {
        continue;
      }

      const body = await readFile(path.join(dir, file), 'utf8');
      await sql.begin(async (tx) => {
        for (const statement of splitSql(body)) {
          await tx.unsafe(statement);
        }
        await tx`INSERT INTO schema_migrations (id) VALUES (${file})`;
      });
    }
  } finally {
    await sql.end({ timeout: 5 });
  }
}

function splitSql(body: string): string[] {
  return body
    .split(';')
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
}

async function main(): Promise<void> {
  const databaseMigrateUrl =
    process.env.DATABASE_MIGRATE_URL || process.env.DATABASE_URL;
  if (!databaseMigrateUrl) {
    throw new Error('Missing required env var DATABASE_MIGRATE_URL or DATABASE_URL');
  }
  await migrate(databaseMigrateUrl);
}

if (require.main === module) {
  main().catch((err: unknown) => {
    console.error(err);
    process.exit(1);
  });
}
