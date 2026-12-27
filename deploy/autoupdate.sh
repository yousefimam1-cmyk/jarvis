#!/usr/bin/env bash
# Looks at the public repo once a minute. New commit on main -> download, build, swap (update.sh waits until
# Jarvis is out of a call and rolls back by itself when the new version is not healthy).
# A commit that failed is not tried again; the next one is.
set -uo pipefail
REPO=${JARVIS_REPO:-https://github.com/yousefimam1-cmyk/jarvis}
BRANCH=${JARVIS_BRANCH:-main}
BASE=/opt/jarvis; STATE=$BASE/autoupdate.commit; WORK=$BASE/autoupdate
exec 9>/run/jarvis-autoupdate.lock; flock -n 9 || exit 0
new=$(timeout 30 git ls-remote "$REPO" "refs/heads/$BRANCH" | cut -f1)
[[ $new =~ ^[0-9a-f]{40}$ ]] || exit 0
[ "$new" != "$(cat "$STATE" 2>/dev/null)" ] || exit 0
echo "new version ${new:0:8}"
rm -rf "$WORK"; mkdir -p "$WORK"
timeout 300 git clone -q --depth 1 --branch "$BRANCH" "$REPO" "$WORK/src" || { echo "download failed, trying again later"; exit 0; }
got=$(git -C "$WORK/src" rev-parse HEAD); echo "$got" > "$STATE"
rm -rf "$WORK/src/.git"
cp -r "$WORK/src/deploy" "$WORK/run"      # a copy: the script must not change while it runs
if bash "$WORK/run/update.sh" "$WORK/src"; then echo "installed ${got:0:8}"; else echo "FAILED ${got:0:8}: the old version stays"; exit 1; fi
