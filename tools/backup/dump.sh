#!/usr/bin/env bash
set -euo pipefail

: "${DATABASE_MIGRATE_URL:?Missing DATABASE_MIGRATE_URL}"

IMAGE="${PG_DUMP_IMAGE:-postgres:17}"
OUT_DIR="${OUT_DIR:-.}"

dump_version="$(docker run --rm "$IMAGE" pg_dump --version)"
server_version_num="$(docker run --rm "$IMAGE" psql "$DATABASE_MIGRATE_URL" -tAc 'SHOW server_version_num')"
dump_major="$(printf '%s\n' "$dump_version" | sed -E 's/.* ([0-9]+)\..*/\1/')"
server_major="$((server_version_num / 10000))"

echo "pg_dump: $dump_version"
echo "server_version_num: $server_version_num"

if [ "$dump_major" -lt "$server_major" ]; then
  echo "pg_dump major $dump_major is older than server major $server_major" >&2
  exit 1
fi

docker run --rm -v "$PWD/$OUT_DIR:/out" "$IMAGE" \
  pg_dump "$DATABASE_MIGRATE_URL" --format=custom --no-owner --no-acl \
  --schema=public --file=/out/arena-public.dump

docker run --rm -v "$PWD/$OUT_DIR:/out" "$IMAGE" \
  pg_dump "$DATABASE_MIGRATE_URL" --format=custom --no-owner --no-acl \
  --data-only --table=auth.users --table=auth.identities --file=/out/arena-auth.dump

test -s "$OUT_DIR/arena-public.dump"
test -s "$OUT_DIR/arena-auth.dump"

tar -cf "$OUT_DIR/arena-backup.tar" -C "$OUT_DIR" arena-public.dump arena-auth.dump
test -s "$OUT_DIR/arena-backup.tar"
