#!/bin/bash
# Nightly consistent copy of the SQLite database (VACUUM INTO), kept 7 days in /opt/euro/backups.
set -euo pipefail
export HOME="${HOME:-/root}"
cd /opt/euro
mkdir -p backups
OUT="backups/qualtech-$(date -u +%F-%H%M).db"
docker compose exec -T app sh -c 'rm -f /data/bk.db'
docker compose exec -T app node -e "const {DatabaseSync}=require('node:sqlite');new DatabaseSync('/data/qualtech.db').exec(\"VACUUM INTO '/data/bk.db'\")"
docker compose cp app:/data/bk.db "$OUT"
docker compose exec -T app sh -c 'rm -f /data/bk.db'
gzip -f "$OUT"
find backups -name '*.db.gz' -mtime +7 -delete
