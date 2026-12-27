#!/usr/bin/env bash
# Slade types the bot token here. It is not shown, not logged and not put on any command line.
set -euo pipefail
set +x
# shellcheck source=deploy/lib.sh
. "$(dirname "$(readlink -f "$0")")/lib.sh"
need_root
[ -t 0 ] || die "run this yourself in a terminal"
printf 'Paste the Discord bot token, then press Enter (nothing will appear): '
IFS= read -rs token
printf '\n'
token=${token//[[:space:]]/}
[[ $token =~ ^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$ ]] || die "that does not look like a bot token, nothing was changed"
umask 077
tmp=$(mktemp "$ROOT/.env.XXXXXX")
{ grep -v '^DISCORD_TOKEN=' "$ROOT/.env" 2>/dev/null || true; printf 'DISCORD_TOKEN=%s\n' "$token"; } >"$tmp"
unset token
mv "$tmp" "$ROOT/.env"
echo "Saved to $ROOT/.env (only the administrator can read it)."
if [ -e "$ROOT/current" ] && docker image inspect "jarvis:$(envget JARVIS_TAG)" >/dev/null 2>&1; then
  dc up -d --no-build --force-recreate
fi
