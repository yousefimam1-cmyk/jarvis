# shellcheck shell=bash
# Shared by install/update/rollback. Source it, do not run it.
ROOT=${JARVIS_ROOT:-/opt/jarvis}

say() { printf '\n== %s\n' "$*"; }
die() { printf 'ERROR: %s\n' "$*" >&2; exit 1; }

need_root() { [ "${JARVIS_TEST:-0}" = 1 ] || [ "$(id -u)" = 0 ] || die "run with sudo"; }

envget() { sed -n "s/^$1=//p" "$ROOT/compose.env" 2>/dev/null | tail -n1; }

envset() {
  local tmp="$ROOT/compose.env.new"
  { grep -v "^$1=" "$ROOT/compose.env" 2>/dev/null || true; printf '%s=%s\n' "$1" "$2"; } >"$tmp"
  mv "$tmp" "$ROOT/compose.env"
}

dc() { docker compose --env-file "$ROOT/compose.env" -f "$ROOT/current/deploy/compose.yaml" "$@"; }

token_is_set() { grep -q '^DISCORD_TOKEN=..*' "$ROOT/.env" 2>/dev/null; }

# Copies the code folder $1 to a new release and prints its tag.
new_release() {
  local tag dest
  tag=$(date -u +%Y%m%d%H%M%S)
  dest="$ROOT/releases/$tag"
  [ -e "$dest" ] && die "release $tag already exists, try again"
  mkdir -p "$dest"
  tar -C "$1" --exclude=./node_modules --exclude=./data --exclude=./.env --exclude=.venv -cf - . | tar -C "$dest" -xf - || { rm -rf "$dest"; die "could not copy the new code (disk full?)"; }
  chmod -R a+rX "$dest"
  echo "$tag"
}

build_release() {
  JARVIS_TAG=$1 docker compose --env-file "$ROOT/compose.env" -f "$ROOT/releases/$1/deploy/compose.yaml" build || return 1
  # Load every module without logging in; a broken module stops the update here.
  JARVIS_TAG=$1 docker compose --env-file "$ROOT/compose.env" -f "$ROOT/releases/$1/deploy/compose.yaml" \
    run --rm --no-deps -T bot node src/index.js --check
}

activate() {
  ln -sfn "$ROOT/releases/$1" "$ROOT/current"
  envset JARVIS_TAG "$1"
}

# A voice call keeps a UDP socket open (Docker's own DNS socket is not counted). FORCE=1 skips the wait.
in_call() { [ "$(docker exec jarvis cat /proc/net/udp 2>/dev/null | tail -n +2 | grep -vc '0B00007F' || true)" -gt 0 ] 2>/dev/null; }
wait_no_call() {
  [ "${FORCE:-}" = 1 ] && return 0
  for _ in $(seq 1 1080); do
    if ! in_call; then sleep 5; in_call || return 0; fi
    sleep 10
  done
  return 1
}

# Healthy and not restarting.
wait_healthy() {
  local state
  for _ in $(seq 1 "${1:-40}"); do
    sleep 5
    state=$(docker inspect -f '{{.State.Health.Status}} {{.RestartCount}}' jarvis 2>/dev/null || echo "none 0")
    case $state in
      "healthy 0") sleep 20
        [ "$(docker inspect -f '{{.State.Running}} {{.RestartCount}}' jarvis)" = "true 0" ] && return 0
        return 1 ;;
      *" 0") ;;
      *) return 1 ;;
    esac
  done
  return 1
}
