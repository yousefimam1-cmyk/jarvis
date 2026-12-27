#!/usr/bin/env bash
# Goes back to the version before the last update. The database is not touched.
# Running it twice returns to the newer version.
set -euo pipefail
# shellcheck source=deploy/lib.sh
. "$(dirname "$(readlink -f "$0")")/lib.sh"
need_root
old=$(envget JARVIS_PREVIOUS)
now=$(envget JARVIS_TAG)
[ -n "$old" ] && [ -d "$ROOT/releases/$old" ] || die "no previous version to go back to"
docker image inspect "jarvis:$old" >/dev/null 2>&1 || build_release "$old"
activate "$old"
envset JARVIS_PREVIOUS "$now"
dc up -d --no-build --force-recreate
wait_healthy || die "version $old is not healthy either: sudo jarvisctl logs"
say "Rolled back to $old"
