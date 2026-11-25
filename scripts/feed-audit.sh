#!/usr/bin/env bash
# e01 gate: run the impeccable detector against the live feed and fail on findings.
#
# Why this script exists instead of a bare `npx impeccable detect <url>`:
#   1. The URL mode waits for networkidle, which this app never reaches, so it
#      dies with "Navigation timeout of 30000 ms exceeded" even though the page
#      renders in ~2s. There is no flag to widen that timeout.
#   2. URL mode needs a system browser. This machine has none in PATH, but it
#      does have Playwright's Chromium, which the tool accepts via
#      IMPECCABLE_BROWSER.
#   3. The working path is therefore: start Chrome with --remote-debugging-port,
#      open the feed ourselves, then scan the already-loaded page via --cdp.
#      --cdp never navigates, so it sidesteps the networkidle wait entirely.
#
# Exit codes mirror impeccable: 0 clean, 2 findings present, 1 harness failure.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BASE_URL="${FEED_AUDIT_URL:-http://localhost:3000/}"
PORT="${FEED_AUDIT_CDP_PORT:-9333}"
VIEWPORT_W="${FEED_AUDIT_WIDTH:-390}"
VIEWPORT_H="${FEED_AUDIT_HEIGHT:-844}"

find_chrome() {
  if [[ -n "${IMPECCABLE_BROWSER:-}" && -x "${IMPECCABLE_BROWSER}" ]]; then
    printf '%s' "${IMPECCABLE_BROWSER}"; return 0
  fi
  # Playwright's cached Chromium has spaces in the binary name, so a plain
  # `-name chrome` search does not find it.
  local candidate
  candidate="$(find "$HOME/Library/Caches/ms-playwright" -type f -perm +111 \
    -path '*/Contents/MacOS/*' 2>/dev/null | grep -iE 'chrome|chromium' | head -1 || true)"
  if [[ -z "$candidate" ]]; then
    candidate="$(command -v google-chrome chromium chromium-browser 2>/dev/null | head -1 || true)"
  fi
  [[ -n "$candidate" ]] && printf '%s' "$candidate" || return 1
}

CHROME="$(find_chrome || true)"
if [[ -z "$CHROME" ]]; then
  echo "feed-audit: no Chromium-based browser found." >&2
  echo "feed-audit: install Chrome or export IMPECCABLE_BROWSER=/path/to/browser." >&2
  exit 1
fi

PROFILE="$(mktemp -d)"
CHROME_PID=""
cleanup() {
  [[ -n "$CHROME_PID" ]] && kill "$CHROME_PID" 2>/dev/null || true
  rm -rf "$PROFILE"
}
trap cleanup EXIT

"$CHROME" --headless=new --disable-gpu --no-sandbox \
  --remote-debugging-port="$PORT" --user-data-dir="$PROFILE" \
  --window-size="${VIEWPORT_W},${VIEWPORT_H}" about:blank >/dev/null 2>&1 &
CHROME_PID=$!

for _ in $(seq 1 30); do
  curl -sf --max-time 2 "http://127.0.0.1:${PORT}/json/version" >/dev/null 2>&1 && break
  sleep 0.5
done
if ! curl -sf --max-time 2 "http://127.0.0.1:${PORT}/json/version" >/dev/null 2>&1; then
  echo "feed-audit: DevTools endpoint never came up on port ${PORT}." >&2
  exit 1
fi

# PUT is the current CDP verb for /json/new; GET is kept for older builds.
curl -sf -X PUT --max-time 15 "http://127.0.0.1:${PORT}/json/new?${BASE_URL}" >/dev/null 2>&1 ||
  curl -sf --max-time 15 "http://127.0.0.1:${PORT}/json/new?${BASE_URL}" >/dev/null 2>&1 || {
  echo "feed-audit: could not open ${BASE_URL} in the browser." >&2
  exit 1
}

# Give the SPA time to fetch the feed and paint. The title is the signal that
# React mounted; the extra settle covers lazy card paint.
for _ in $(seq 1 40); do
  if curl -sf --max-time 2 "http://127.0.0.1:${PORT}/json" | grep -q 'Riffle'; then
    break
  fi
  sleep 0.5
done
sleep 2

echo "feed-audit: scanning ${BASE_URL} via CDP ${PORT}"
cd "$ROOT"
set +e
npx --yes impeccable detect --cdp "$PORT" --target localhost
code=$?
set -e
case $code in
  0) echo "feed-audit: clean — no findings." ;;
  2) echo "feed-audit: findings present (see above)." ;;
  *) echo "feed-audit: harness failure (exit ${code})." ;;
esac
exit $code
