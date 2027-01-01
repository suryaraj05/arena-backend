import { createSql } from '../src/db/sql';

const TABLES = [
  'schema_migrations',
  'users',
  'games',
  'game_profiles',
  'teams',
  'team_members',
  'team_invites',
  'tournaments',
  'registrations',
  'registration_players',
  'idempotency_keys',
  'tournament_rooms',
  'tournament_announcements',
  'registration_results',
  'payment_settings',
];

describe('schema', () => {
  const sql = createSql(process.env.DATABASE_URL as string, 1);

  afterAll(async () => {
    await sql.end({ timeout: 5 });
  });

  it('seeds BGMI and Free Fire MAX', async () => {
    const rows = await sql<{ code: string }[]>`
      SELECT code FROM games ORDER BY code
    `;
    expect(rows.map((r) => r.code)).toEqual(['bgmi', 'ff_max']);
  });

  it('enables RLS on every table and defines no policies', async () => {
    const rls = await sql<{ relname: string; relrowsecurity: boolean }[]>`
      SELECT c.relname, c.relrowsecurity
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public'
        AND c.relkind = 'r'
        AND c.relname = ANY(${TABLES})
      ORDER BY c.relname
    `;
    expect(rls).toHaveLength(TABLES.length);
    expect(rls.every((row) => row.relrowsecurity)).toBe(true);

    const policies = await sql<{ tablename: string }[]>`
      SELECT tablename
      FROM pg_policies
      WHERE schemaname = 'public'
        AND tablename = ANY(${TABLES})
    `;
    expect(policies).toEqual([]);
  });

  it('rejects slots_taken above capacity', async () => {
    await sql`INSERT INTO users (id, username, dob) VALUES ('11111111-1111-1111-1111-111111111111', 'capcheck', '2000-01-01')`;
    const [game] = await sql<{ id: string }[]>`SELECT id FROM games WHERE code = 'bgmi'`;
    expect(game).toBeDefined();

    try {
      await expect(
        sql`
          INSERT INTO tournaments (
            game_id, name, team_size, capacity, slots_taken, state,
            reg_opens_at, reg_closes_at, starts_at, created_by
          ) VALUES (
            ${game!.id},
            'Overflow',
            1,
            1,
            2,
            'draft',
            now(),
            now() + interval '1 day',
            now() + interval '2 day',
            '11111111-1111-1111-1111-111111111111'
          )
        `,
      ).rejects.toThrow();
    } finally {
      await sql`DELETE FROM users WHERE id = '11111111-1111-1111-1111-111111111111'`;
    }
  });
});
