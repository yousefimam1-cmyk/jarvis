#!/usr/bin/env bash
# Prints "sha256  path" for every file of every finished call. Used by FETCH_CALLS on the PC.
set -euo pipefail
cd "${JARVIS_ROOT:-/opt/jarvis}/data/calls"

finished() {
  grep -Eq '"ended_utc_ms"[[:space:]]*:[[:space:]]*[0-9]' "$1/call.json" 2>/dev/null && return 0
  # A call cut off by a crash never gets an end time: take it after 60 quiet minutes.
  [ -z "$(find "$1" -type f -mmin -60 -print -quit)" ]
}

hash_files() { xargs -0 -r sha256sum --; }

# Marker or note files lying directly in calls/
find . -maxdepth 1 -type f ! -name '*.tmp' ! -name '*.part' -print0 | hash_files
while IFS= read -r -d '' dir; do
  finished "$dir" || continue
  find "$dir" -type f ! -name '*.tmp' ! -name '*.part' -print0 | hash_files
done < <(find . -mindepth 1 -maxdepth 1 -type d ! -name lost+found -print0)
