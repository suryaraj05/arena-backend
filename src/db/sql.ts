import postgres from 'postgres';

export type SqlClient = ReturnType<typeof postgres>;

export function createSql(url: string, max = 10): SqlClient {
  return postgres(url, {
    max,
    prepare: false,
  });
}
