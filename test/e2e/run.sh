#!/usr/bin/env bash
# End-to-end test of the plugin in CLIProxyAPI with a mock model API.
# Build first: docker build --platform linux/amd64 --output dist .
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../.." && pwd)
version=$(sed -n 's/^const Version = "\(.*\)"$/\1/p' "$root/gateway/plugin.go")
plugin="$root/dist/secretguard-v$version.so"
if [ ! -f "$plugin" ]; then
  echo "$plugin is missing. Build first: docker build --platform linux/amd64 --output dist ." >&2
  exit 1
fi

E2E_DIR=$(mktemp -d)
export E2E_DIR
# The client key in config.yaml. It only exists in this test.
client_key=e2e-client-key
compose=(docker compose -f "$here/compose.yaml" -p secretguard-e2e)

# shellcheck disable=SC2329 # called by trap
cleanup() {
  "${compose[@]}" logs cpa > "$E2E_DIR/cpa.log" 2>&1 || true
  "${compose[@]}" down -v > /dev/null 2>&1 || true
  # Keep the log only: the rest holds test keys and recorded requests.
  trash "$E2E_DIR/data" "$E2E_DIR/received" "$E2E_DIR/secrets" "$E2E_DIR/plugins" "$E2E_DIR/own-key-first.json" 2> /dev/null || true
  echo "logs: $E2E_DIR/cpa.log"
}
trap cleanup EXIT

mkdir -p "$E2E_DIR"/{data,received,secrets,plugins/linux/amd64}
cp "$here/config.yaml" "$E2E_DIR/data/config.yaml"
cp "$plugin" "$E2E_DIR/plugins/linux/amd64/"
# A throwaway key for this test only.
openssl rand -hex 32 > "$E2E_DIR/secrets/key"

wait_ready() {
  for _ in $(seq 1 60); do
    if curl -fsS -o /dev/null -H "Authorization: Bearer $client_key" http://127.0.0.1:18317/v1/models; then
      return 0
    fi
    sleep 1
  done
  echo "CLIProxyAPI did not start" >&2
  return 1
}

"${compose[@]}" up -d --quiet-pull
wait_ready
"${compose[@]}" logs cpa 2>&1 | grep -i -E "secretguard|plugin" | head -5 || true

status=0
python3 "$here/check.py" normal || status=1

# A key file that cannot be read must block every request.
echo "--- restart with an unreadable key file"
"${compose[@]}" stop cpa > /dev/null
trash "$E2E_DIR/secrets/key"
"${compose[@]}" start cpa > /dev/null
wait_ready
python3 "$here/check.py" broken-key || status=1

# Without key_file, as after a plugin store install, the plugin makes its own key
# in the plugin data directory and keeps it across restarts.
echo "--- restart without key_file"
"${compose[@]}" stop cpa > /dev/null
sed -i.bak '/key_file:/d' "$E2E_DIR/data/config.yaml"
"${compose[@]}" start cpa > /dev/null
wait_ready
python3 "$here/check.py" own-key || status=1
echo "--- restart with the same own key"
"${compose[@]}" restart cpa > /dev/null
wait_ready
python3 "$here/check.py" own-key-again || status=1

# A kill gives the plugin no shutdown call. The next start must record an
# unclean stop from the last checkpoint.
echo "--- kill and start again"
"${compose[@]}" kill cpa > /dev/null
"${compose[@]}" start cpa > /dev/null
wait_ready
python3 "$here/check.py" after-kill || status=1

exit "$status"
