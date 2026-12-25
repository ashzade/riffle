#!/usr/bin/env bash
# check.sh — `npm run check` standalone: lint, typecheck, deploy:check, then the a11y
# gate against a server this script boots itself (the shape CI uses), so no pre-running
# server is assumed. The server runs on an isolated mktemp DATA_DIR/LOG_DIR and is
# killed on exit; the a11y gate's own exit code (0/1/2 contract) is preserved.
set -uo pipefail
cd "$(dirname "$0")/.."

npm run lint && npm run typecheck && npm run deploy:check || exit $?

RUN_TMP="$(mktemp -d)"
trap 'kill "${server_pid:-}" 2>/dev/null || true; rm -rf "$RUN_TMP"' EXIT
mkdir -p "$RUN_TMP/data" "$RUN_TMP/logs"
DATA_DIR="$RUN_TMP/data" LOG_DIR="$RUN_TMP/logs" npx tsx server.ts >"$RUN_TMP/server.log" 2>&1 &
server_pid=$!

for _ in $(seq 1 60); do
  sleep 2
  curl -sf -o /dev/null http://127.0.0.1:3000/feed && break
done
curl -sf -o /dev/null http://127.0.0.1:3000/feed || {
  echo "check: the feed server never answered on :3000; the a11y gate cannot grade a page it cannot load" >&2
  tail -n 40 "$RUN_TMP/server.log" >&2 || true
  exit 1
}

rc=0
A11Y_AUDIT_URL=http://127.0.0.1:3000/feed npm run a11y:audit || rc=$?
if [ "$rc" -gt 2 ]; then
  echo "check: a11y gate exited ${rc}, outside its 0/1/2 contract" >&2
  exit 1
fi
exit "$rc"
