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

Do not run migrations on app startup. Run them as a separate command against `DATABASE_MIGRATE_URL`.

Use the Supabase **transaction pooler** URI (port 6543) for `DATABASE_URL`. Use the **session pooler** URI for `DATABASE_MIGRATE_URL` from the host and GitHub Actions (IPv4). Direct URIs are IPv6-only unless the project has the IPv4 add-on.

The current free host is a Render Docker web service. Set `NODE_ENV=production`, `DB_POOL_MAX=5`, `SUPABASE_URL`, and `DATABASE_URL` on the service. Health check: `GET /api/v1/health`. Free Render instances sleep after 15 idle minutes and wake on the next request.

Cloud Run remains an optional later path. Replace `PROJECT_ID` and the secret values. These commands are for you to run; nothing here deploys automatically.

```powershell
gcloud auth login
gcloud config set project PROJECT_ID
gcloud services enable run.googleapis.com artifactregistry.googleapis.com secretmanager.googleapis.com cloudbuild.googleapis.com

gcloud artifacts repositories create arena --repository-format=docker --location=asia-south1

$env:DATABASE_URL_VALUE = "TRANSACTION_POOLER_URI"
$env:DATABASE_MIGRATE_URL_VALUE = "SESSION_POOLER_URI"
$env:SUPABASE_URL_VALUE = "https://YOUR_PROJECT.supabase.co"
[System.IO.File]::WriteAllText("$pwd\secret.tmp", $env:DATABASE_URL_VALUE)
gcloud secrets create arena-database-url --data-file=secret.tmp
[System.IO.File]::WriteAllText("$pwd\secret.tmp", $env:DATABASE_MIGRATE_URL_VALUE)
gcloud secrets create arena-database-migrate-url --data-file=secret.tmp
[System.IO.File]::WriteAllText("$pwd\secret.tmp", $env:SUPABASE_URL_VALUE)
gcloud secrets create arena-supabase-url --data-file=secret.tmp
Remove-Item secret.tmp

$projectNumber = gcloud projects describe PROJECT_ID --format="value(projectNumber)"
$runtimeSa = "$projectNumber-compute@developer.gserviceaccount.com"
gcloud secrets add-iam-policy-binding arena-database-url --member="serviceAccount:$runtimeSa" --role="roles/secretmanager.secretAccessor"
gcloud secrets add-iam-policy-binding arena-database-migrate-url --member="serviceAccount:$runtimeSa" --role="roles/secretmanager.secretAccessor"
gcloud secrets add-iam-policy-binding arena-supabase-url --member="serviceAccount:$runtimeSa" --role="roles/secretmanager.secretAccessor"

gcloud builds submit --tag asia-south1-docker.pkg.dev/PROJECT_ID/arena/api:latest

gcloud run jobs deploy arena-migrate --image asia-south1-docker.pkg.dev/PROJECT_ID/arena/api:latest --region asia-south1 --command node --args dist/db/migrate.js --set-secrets DATABASE_URL=arena-database-url:latest,DATABASE_MIGRATE_URL=arena-database-migrate-url:latest --max-retries 0
gcloud run jobs execute arena-migrate --region asia-south1 --wait

gcloud run deploy arena-api --image asia-south1-docker.pkg.dev/PROJECT_ID/arena/api:latest --region asia-south1 --allow-unauthenticated --port 8080 --max 2 --max-instances 2 --set-env-vars NODE_ENV=production,DB_POOL_MAX=5 --set-secrets DATABASE_URL=arena-database-url:latest,SUPABASE_URL=arena-supabase-url:latest
```

`--max 2` and `DB_POOL_MAX=5` keep at most 10 app connections. Supabase Free allows 200 pooler clients and 60 direct connections; leave the rest for Auth and admin sessions.

Health check: `GET /api/v1/health`.

Later deploys: rebuild the image, run `arena-migrate`, then `gcloud run deploy` again.

## Rollback

On Render, open the service, choose a previous successful deploy, and roll back. Cloud Run:

```powershell
gcloud run revisions list --service arena-api --region asia-south1
gcloud run services update-traffic arena-api --region asia-south1 --to-revisions REVISION_NAME=100
```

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
