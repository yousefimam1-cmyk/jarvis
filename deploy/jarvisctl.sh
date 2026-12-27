#!/usr/bin/env bash
# Everyday commands: sudo jarvisctl status|logs|restart|stop|start|token|backup|rollback|tunnel on|off
set -euo pipefail
HERE=$(dirname "$(readlink -f "$0")")
# shellcheck source=deploy/lib.sh
. "$HERE/lib.sh"
need_root
case ${1:-status} in
  status) dc ps; df -h "$ROOT/data" "$ROOT/data/calls"; docker stats --no-stream jarvis 2>/dev/null || true ;;
  logs) dc logs --tail "${2:-100}" ;;
  restart) token_is_set || die "set the token first: sudo jarvisctl token"; dc up -d --no-build --force-recreate ;;  # also reloads .env
  stop) dc stop ;;
  start) token_is_set || die "set the token first: sudo jarvisctl token"; dc up -d --no-build ;;
  token) exec bash "$HERE/set-token.sh" ;;
  key) exec bash "$HERE/set-key.sh" "${2:-GROQ_API_KEY}" ;;
  backup) exec bash "$HERE/backup.sh" ;;
  rollback) exec bash "$HERE/rollback.sh" ;;
  tunnel)
    case ${2:-} in
      on)
        [ -t 0 ] || die "run this yourself in a terminal"
        printf 'Paste the Cloudflare tunnel token, then press Enter (nothing will appear): '
        IFS= read -rs token; printf '\n'
        token=${token//[[:space:]]/}
        [[ $token =~ ^[A-Za-z0-9_=-]{40,}$ ]] || die "that does not look like a tunnel token, nothing was changed"
        printf 'Web address of the player (like https://music.example.com): '
        IFS= read -r url; url=${url%/}
        [[ $url =~ ^https://[A-Za-z0-9.-]+$ ]] || die "the address must look like https://music.example.com, nothing was changed"
        printf '%s\n' "$url" >"$ROOT/data/web_url.txt"; chmod 644 "$ROOT/data/web_url.txt"
        (umask 077; printf 'TUNNEL_TOKEN=%s\n' "$token" >"$ROOT/tunnel.env"); unset token
        envset JARVIS_TUNNEL_ENV "$ROOT/tunnel.env"
        envset COMPOSE_PROFILES tunnel
        dc up -d --no-build ;;
      off)
        dc --profile tunnel rm -sf tunnel
        envset COMPOSE_PROFILES ""
        rm -f "$ROOT/data/web_url.txt"
        echo "tunnel off" ;;
      *) die "use: jarvisctl tunnel on|off" ;;
    esac ;;
  models) dc run --rm --no-deps -T bot python3 workers/speech/get_models.py /app/data/models "${2:-all}" ;;  # full profile only
  watchdog)
    if [ "$(docker inspect -f '{{.State.Health.Status}}' jarvis 2>/dev/null)" = unhealthy ]; then
      echo "jarvis unhealthy, restarting"; docker restart jarvis
    fi ;;
  *) die "unknown command: $1" ;;
esac
