#!/usr/bin/env bash
# Usage: sudo bash update.sh <folder with the new bot code>
# A failed build changes nothing; a version that does not stay healthy is rolled back.
# Exit codes for autoupdate.sh: 1 = nothing was swapped, 3 = swapped but bad (do not try it again), 75 = still in a call.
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
build_release "$tag" || { rm -rf "$ROOT/releases/$tag"; docker image rm "jarvis:$tag" >/dev/null 2>&1 || true; die "build failed, still running $old"; }
if [ -f "$ROOT/data/jarvis.db" ]; then bash "$HERE/backup.sh"; fi
wait_no_call || { rm -rf "$ROOT/releases/$tag"; docker image rm "jarvis:$tag" >/dev/null 2>&1 || true; echo "ERROR: still in a call after 3 hours, nothing was swapped. Run the update again later" >&2; exit 75; }
activate "$tag"
envset JARVIS_PREVIOUS "$old"
if ! token_is_set; then say "Updated to $tag (no token yet, not started)"; exit 0; fi
# In the condition, so that a failing 'up' also goes back instead of ending the script with no bot running.
if ! dc up -d --no-build || ! wait_healthy; then
  say "New version is not healthy, going back to $old"
  activate "$old"
  dc up -d --no-build --force-recreate || { sleep 10; dc up -d --no-build --force-recreate || true; }
  if wait_healthy; then echo "ERROR: update failed, $old restored. See: sudo jarvisctl logs" >&2; else echo "ERROR: update failed and $old is not healthy either. See: sudo jarvisctl logs" >&2; fi
  exit 3
fi
say "Updated to $tag"
# The server runs a copy of autoupdate.sh; without this, fixes to it would never arrive.
auto=${JARVIS_AUTOUPDATE_BIN:-/usr/local/bin/jarvis-autoupdate}
if [ -f "$auto" ] && [ ! -L "$auto" ] && ! cmp -s "$HERE/autoupdate.sh" "$auto"; then
  install -m 755 "$HERE/autoupdate.sh" "$auto.new" && mv -f "$auto.new" "$auto" || echo "could not refresh $auto" >&2
fi
# Keep the three newest releases plus the previous one.
find "$ROOT/releases" -mindepth 1 -maxdepth 1 -type d | sort -r | tail -n +4 | while read -r dir; do
  t=$(basename "$dir")
  [ "$t" = "$old" ] && continue
  rm -rf "$dir"
  docker image rm "jarvis:$t" >/dev/null 2>&1 || true
done
docker builder prune -f --filter until=168h >/dev/null 2>&1 || true
