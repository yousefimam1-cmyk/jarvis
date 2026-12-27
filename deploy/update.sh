#!/usr/bin/env bash
# Usage: sudo bash update.sh <folder with the new bot code>
# A failed build changes nothing; a version that does not stay healthy is rolled back.
set -euo pipefail
HERE=$(dirname "$(readlink -f "$0")")
# shellcheck source=deploy/lib.sh
. "$HERE/lib.sh"
need_root
SRC=${1:-$(dirname "$HERE")}
[ -f "$SRC/src/index.js" ] || die "bot code not found in $SRC"
[ -L "$ROOT/current" ] || die "not installed yet, run install.sh"
[ "$(readlink -f "$SRC")" = "$(readlink -f "$ROOT/current")" ] && die "that is the running version; give the NEW code folder"
old=$(envget JARVIS_TAG)
tag=$(new_release "$SRC")
say "Building $tag"
build_release "$tag" || { rm -rf "$ROOT/releases/$tag"; die "build failed, still running $old"; }
if [ -f "$ROOT/data/jarvis.db" ]; then bash "$HERE/backup.sh"; fi
wait_no_call || die "still in a call after 3 hours, nothing was swapped. Run the update again later"
activate "$tag"
envset JARVIS_PREVIOUS "$old"
if ! token_is_set; then say "Updated to $tag (no token yet, not started)"; exit 0; fi
dc up -d --no-build
if ! wait_healthy; then
  say "New version is not healthy, going back to $old"
  activate "$old"
  dc up -d --no-build --force-recreate
  die "update failed, $old restored. See: sudo jarvisctl logs"
fi
say "Updated to $tag"
# Keep the three newest releases plus the previous one.
find "$ROOT/releases" -mindepth 1 -maxdepth 1 -type d | sort -r | tail -n +4 | while read -r dir; do
  t=$(basename "$dir")
  [ "$t" = "$old" ] && continue
  rm -rf "$dir"
  docker image rm "jarvis:$t" >/dev/null 2>&1 || true
done
docker builder prune -f --filter until=168h >/dev/null 2>&1 || true
