#!/usr/bin/env bash
# Slade types an optional service key here. It is not shown, not logged and not put on any command line.
# Usage: sudo jarvisctl key GROQ_API_KEY
set -euo pipefail
set +x
# shellcheck source=deploy/lib.sh
. "$(dirname "$(readlink -f "$0")")/lib.sh"
need_root
name=${1:-GROQ_API_KEY}
case $name in ANTHROPIC_API_KEY|ELEVENLABS_API_KEY|ELEVENLABS_VOICE_ID|GROQ_API_KEY|GEMINI_API_KEY|YOUTUBE_API_KEY|JAMENDO_CLIENT_ID|RIOT_API_KEY) ;; *) die "unknown key name $name" ;; esac
[ -t 0 ] || die "run this yourself in a terminal"
printf 'Paste the %s, then press Enter (nothing will appear): ' "$name"
IFS= read -rs value; printf '\n'
value=${value//[[:space:]]/}
[[ $value =~ ^[A-Za-z0-9_.-]{8,300}$ ]] || die "that does not look like a key, nothing was changed"
umask 077
tmp=$(mktemp "$ROOT/.env.XXXXXX")
{ grep -v "^$name=" "$ROOT/.env" 2>/dev/null || true; printf '%s=%s\n' "$name" "$value"; } >"$tmp"
unset value
mv "$tmp" "$ROOT/.env"
echo "Saved $name to $ROOT/.env (only the administrator can read it)."
if token_is_set && [ -e "$ROOT/current" ] && docker image inspect "jarvis:$(envget JARVIS_TAG)" >/dev/null 2>&1; then
  dc up -d --no-build --force-recreate
fi
