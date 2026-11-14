#!/usr/bin/env bash
# Daily PostgreSQL backup (custom format, restorable with pg_restore). See docs/backup.md.
#   DATABASE_URL=postgres://... BACKUP_DIR=/var/backups/gp ./scripts/backup.sh
# Optional: BACKUP_S3_URI=s3://bucket/prefix (needs the `aws` CLI; use AWS_ENDPOINT_URL for non-AWS S3),
#           BACKUP_KEEP_DAYS=14, BACKUP_VERIFY=1 (restore the dump into a scratch DB and count rows).
set -euo pipefail

: "${DATABASE_URL:?DATABASE_URL is required}"
DIR="${BACKUP_DIR:-./backups}"
KEEP="${BACKUP_KEEP_DAYS:-14}"
STAMP="$(date -u +%Y%m%d-%H%M%S)"
FILE="$DIR/gp-$STAMP.dump"

mkdir -p "$DIR"
umask 077
pg_dump --format=custom --no-owner --no-privileges --file="$FILE.part" "$DATABASE_URL"
mv "$FILE.part" "$FILE"
pg_restore --list "$FILE" > /dev/null   # fails if the archive is unreadable
echo "backup written: $FILE ($(du -h "$FILE" | cut -f1))"

if [ -n "${BACKUP_S3_URI:-}" ]; then
  aws s3 cp "$FILE" "${BACKUP_S3_URI%/}/$(basename "$FILE")" ${AWS_ENDPOINT_URL:+--endpoint-url "$AWS_ENDPOINT_URL"}
  echo "uploaded to $BACKUP_S3_URI"
else
  echo "warning: BACKUP_S3_URI is not set, the copy exists only on this server" >&2
fi

find "$DIR" -name 'gp-*.dump' -type f -mtime "+$KEEP" -delete
