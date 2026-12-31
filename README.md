# Arena Backend

NestJS API for BGMI and Free Fire MAX tournaments. REST under `/api/v1`, OpenAPI at `/docs`.

## Setup

Requirements: Node 22+, Docker.

```powershell
copy .env.example .env
docker compose up -d
npm ci
npm run db:migrate
npm run start:dev
```

Local Google tokens: set `SUPABASE_URL` and `SUPABASE_ANON_KEY` in `.env`, then `npm run local:token`. That page is for local use only and is not in the production image.

Tests use the same Docker Postgres:

```powershell
npm test
```

## First admin

1. Sign in and complete `POST /api/v1/onboarding`.
2. Read your user id from `GET /api/v1/me`.
3. Promote that row:

```powershell
docker exec arena-postgres psql -U arena -d arena -c "UPDATE users SET role = 'admin' WHERE id = 'USER_UUID';"
```

On Supabase, run the same `UPDATE` in the SQL editor.

## Deploy

The API is hosted on Render as a free Docker web service:

- Service: `arena-api`
- URL: `https://arena-api-lsbb.onrender.com`
- Docs: `https://arena-api-lsbb.onrender.com/docs`
- Repo: `https://github.com/suryaraj05/arena-backend`
- Region: Frankfurt
- Health check: `GET /api/v1/health`

Do not run migrations on app startup. Run them as a separate command against `DATABASE_MIGRATE_URL`.

Use the Supabase **transaction pooler** URI (port 6543) for `DATABASE_URL`. Use the **session pooler** URI (port 5432) for `DATABASE_MIGRATE_URL` (IPv4). Direct URIs are IPv6-only unless the project has the IPv4 add-on.

Set these on the Render service:

- `NODE_ENV=production`
- `DB_POOL_MAX=5`
- `SUPABASE_URL`
- `DATABASE_URL` (transaction pooler, port 6543)
- `PROXY_SHARED_SECRET` (at least 32 characters; same value as the Vercel proxy)

Render injects `PORT`. The app already listens on `0.0.0.0`. Free instances sleep after 15 idle minutes and wake on the next request. Pushes to `main` auto-deploy.

`DB_POOL_MAX=5` keeps the free instance inside Supabase Free pooler limits. Supabase Free allows 200 pooler clients and 60 direct connections; leave the rest for Auth and admin sessions.

## Rollback

On Render, open `arena-api`, choose a previous successful deploy, and roll back.

Rollback does not undo migrations. Restore a dump if a migration must be reversed.

## Backup and restore

Nightly GitHub Actions dumps the database at 00:00 IST with `postgres:17` (`pg_dump` 17). New Supabase projects run Postgres 17; older projects still on 15 are also dumpable with 17. The job fails if `pg_dump` is older than the server, or if dump or encryption fails.

The encrypted artifact is `arena-backup.tar.enc`. After decrypt it contains:

- `arena-public.dump`: schema `public` tables `game_profiles`, `games`, `idempotency_keys`, `registration_players`, `registrations`, `schema_migrations`, `team_invites`, `team_members`, `teams`, `tournaments`, `users`
- `arena-auth.dump`: data only for `auth.users` and `auth.identities`, including the original user IDs and Google identity rows

`auth.sessions` and refresh tokens are omitted. Users sign in again on a new project. The dump does not include Storage objects.

Add repository secrets `DATABASE_MIGRATE_URL` (session pooler URI as the `postgres` role) and `BACKUP_ENCRYPTION_KEY`. Keep the encryption key outside GitHub as well.

Restore onto a local database:

```powershell
$env:BACKUP_ENCRYPTION_KEY = "YOUR_BACKUP_KEY"
node tools/backup/crypt.mjs decrypt arena-backup.tar.enc arena-backup.tar
tar -xf arena-backup.tar
docker exec arena-postgres psql -U arena -d postgres -c "DROP DATABASE IF EXISTS arena_restore;"
docker exec arena-postgres psql -U arena -d postgres -c "CREATE DATABASE arena_restore;"
docker cp arena-public.dump arena-postgres:/tmp/arena-public.dump
docker exec arena-postgres pg_restore -U arena -d arena_restore --no-owner --no-acl /tmp/arena-public.dump
docker exec arena-postgres psql -U arena -d arena_restore -c "SELECT id FROM schema_migrations ORDER BY id;"
```

Restore into a new Supabase project:

1. Create the project in the same region and enable Google Auth with the same Google client.
2. Decrypt and extract as above.
3. Restore Auth rows first, keeping the same IDs. Use the new project's session pooler URI:

```powershell
docker run --rm -v ${PWD}:/in postgres:17 pg_restore --dbname "NEW_PROJECT_SESSION_POOLER_URI" --data-only --no-owner --no-acl /in/arena-auth.dump
```

4. Restore `public` after Auth, so `public.users.id` still matches `auth.users.id`:

```powershell
docker run --rm -v ${PWD}:/in postgres:17 pg_restore --dbname "NEW_PROJECT_SESSION_POOLER_URI" --clean --if-exists --no-owner --no-acl --schema=public /in/arena-public.dump
```

5. Point the API `SUPABASE_URL` and pooler URIs at the new project. Existing access tokens will not work; users sign in with Google again and keep the same `auth.users.id`, which matches `public.users.id`.
