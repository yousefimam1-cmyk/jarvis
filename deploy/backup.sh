#!/usr/bin/env bash
# Consistent copy of data/jarvis.db, gzipped, last 14 kept.
set -euo pipefail
# shellcheck source=deploy/lib.sh
. "$(dirname "$(readlink -f "$0")")/lib.sh"
need_root
db="$ROOT/data/jarvis.db"
[ -f "$db" ] || { echo "no database yet"; exit 0; }
# Run as the data owner so SQLite never leaves root-owned files next to the database.
run=()
if [ "$(id -u)" = 0 ]; then run=(setpriv "--reuid=$(envget JARVIS_UID)" "--regid=$(envget JARVIS_GID)" --clear-groups); fi
out="$ROOT/backups/jarvis-$(date -u +%Y%m%d-%H%M%S).db"
umask 077
"${run[@]}" sqlite3 "$db" ".timeout 10000" ".backup '$out'"
[ "$("${run[@]}" sqlite3 "$out" 'PRAGMA integrity_check;')" = ok ] || die "backup failed its integrity check: $out"
"${run[@]}" gzip "$out"
find "$ROOT/backups" -name 'jarvis-*.db.gz' | sort -r | tail -n +15 | xargs -r rm -f
echo "backup: $out.gz"
