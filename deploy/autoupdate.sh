#!/usr/bin/env bash
# Looks at the public repo once a minute. New commit on main -> download, build, swap (update.sh waits until
# Jarvis is out of a call and rolls back by itself when the new version is not healthy).
# A commit that was swapped in and was bad is not tried again; the next one is. When nothing was swapped (no network
# during the build, server restarted, disk full) it is tried 3 times, 15 minutes apart. A long call does not count as a try.
set -uo pipefail
REPO=${JARVIS_REPO:-https://github.com/yousefimam1-cmyk/jarvis}
BRANCH=${JARVIS_BRANCH:-main}
BASE=${JARVIS_ROOT:-/opt/jarvis}; STATE=$BASE/autoupdate.commit; TRIES=$BASE/autoupdate.tries; WORK=$BASE/autoupdate
exec 9>"${JARVIS_LOCK:-/run/jarvis-autoupdate.lock}"; flock -n 9 || exit 0
new=$(timeout 30 git ls-remote "$REPO" "refs/heads/$BRANCH" | cut -f1)
[[ $new =~ ^[0-9a-f]{40}$ ]] || exit 0
[ "$new" != "$(cat "$STATE" 2>/dev/null)" ] || exit 0
read -r tried n at < <(cat "$TRIES" 2>/dev/null; echo) || true
[ "${tried:-}" = "$new" ] && [[ ${n:-} =~ ^[0-9]+$ && ${at:-} =~ ^[0-9]+$ ]] || { n=0; at=0; }
[ "$n" -lt 3 ] || exit 0
[ $(( $(date +%s) - at )) -ge 900 ] || exit 0
echo "new version ${new:0:8}"
rm -rf "$WORK"; mkdir -p "$WORK"
timeout 300 git clone -q --depth 1 --branch "$BRANCH" "$REPO" "$WORK/src" || { echo "download failed, trying again later"; exit 0; }
got=$(git -C "$WORK/src" rev-parse HEAD) || exit 0
echo "$got $((n + 1)) $(date +%s)" > "$TRIES"      # before the work: a crash in the middle counts as a try, so this can never loop
rm -rf "$WORK/src/.git"
cp -r "$WORK/src/deploy" "$WORK/run"      # a copy: the script must not change while it runs
bash "$WORK/run/update.sh" "$WORK/src"; rc=$?
case $rc in
  0) echo "$got" > "$STATE"; rm -f "$TRIES"; echo "installed ${got:0:8}" ;;
  3) echo "$got" > "$STATE"; rm -f "$TRIES"; echo "FAILED ${got:0:8}: the old version stays"; exit 1 ;;
  75) rm -f "$TRIES"; echo "still in a call, trying ${got:0:8} again" ;;
  *) echo "FAILED ${got:0:8}: nothing was swapped (try $((n + 1)) of 3)"; exit 1 ;;
esac
