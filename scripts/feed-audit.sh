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
# One surface per run: `detect --cdp` attaches to exactly one page and exits 1 when --target matches
# more than one ("2 pages on 127.0.0.1:9333 match \"localhost\""). The feed is e01's named surface,
# and it renders the same app shell, so the page ground is visible there.
BASE_URL="${FEED_AUDIT_URL:-http://localhost:3000/feed}"
PORT="${FEED_AUDIT_CDP_PORT:-9333}"
VIEWPORT_W="${FEED_AUDIT_WIDTH:-390}"
VIEWPORT_H="${FEED_AUDIT_HEIGHT:-844}"

# Preflight: the detector only criticises what it can see. With nothing answering, the
# browser renders its own error page, the scan finds no anti-patterns in it, and the gate reports
# a clean feed. A green gate over a dead server is worse than no gate, so check before spawning.
if ! curl -sf --max-time 3 -o /dev/null "$BASE_URL"; then
  echo "feed-audit: no server answering at ${BASE_URL}." >&2
  echo "feed-audit: start it with \`npm run dev\`, or point FEED_AUDIT_URL at the running app." >&2
  exit 1
fi

# One browser discovery for the repo: scripts/lib/headless-browser.mjs is what the render-contract
# suite and CI already use. The previous local `find | head -1` matched nine executables under the
# Playwright cache (Crashpad handlers, GPU/WebRTC helpers) and could pick one that is not a browser.
CHROME=""
if [[ -f "${ROOT}/scripts/lib/headless-browser.mjs" ]]; then
  CHROME="$(node --input-type=module -e "
    import { findChrome } from '${ROOT}/scripts/lib/headless-browser.mjs';
    const found = findChrome();
    if (found) process.stdout.write(found);
  " 2>/dev/null || true)"
fi
if [[ -z "$CHROME" && -n "${IMPECCABLE_BROWSER:-}" && -x "${IMPECCABLE_BROWSER:-}" ]]; then
  CHROME="${IMPECCABLE_BROWSER}"
fi

# The baseline is a measurement of one detector build, so the gate must run that build and not
# "whatever npx serves today". A cached CLI is used only when its package.json says it is the pinned
# version; otherwise fall through to npx, which resolves the exact spec. The package layout moved
# (src/index.js in older builds, cli/bin/cli.js per package.json "bin" in 4.11.1), so both are tried.
IMPECCABLE_VERSION="${FEED_AUDIT_IMPECCABLE_VERSION:-4.11.1}"
IMPECCABLE_SRC=""
for candidate in "${HOME}/.npm/_npx"/*/node_modules/impeccable/cli/bin/cli.js \
                 "${HOME}/.npm/_npx"/*/node_modules/impeccable/src/index.js; do
  [[ -f "$candidate" ]] || continue
  # The entry point's depth inside the package varies, so locate the package root by path. Pure
  # parameter expansion: BSD sed rejects the equivalent s### expression, which once turned a version
  # check into a harness failure that looked like a verdict.
  pkg_root="${candidate%/impeccable/*}/impeccable/"
  cached_version="$(sed -n 's/.*"version": *"\([0-9][0-9.]*\)".*/\1/p' "${pkg_root}package.json" 2>/dev/null | head -1)"
  if [[ "$cached_version" == "$IMPECCABLE_VERSION" ]]; then IMPECCABLE_SRC="$candidate"; break; fi
done

PROFILE="$(mktemp -d)"
CHROME_PID=""
cleanup() {
  # The exit status of the trap becomes the script's exit status under `set -e`, and Chrome keeps
  # writing to its profile after SIGTERM. Killing without reaping made `rm -rf` fail with
  # "Directory not empty", which overwrote the detector's verdict: a run that found anti-patterns
  # reported a harness failure instead. Capture the status first, then tear down tolerantly.
  local status=$?
  if [[ -n "$CHROME_PID" ]]; then
    kill "$CHROME_PID" 2>/dev/null || true
    for _ in $(seq 1 20); do
      kill -0 "$CHROME_PID" 2>/dev/null || break
      sleep 0.25
    done
    kill -9 "$CHROME_PID" 2>/dev/null || true
    wait "$CHROME_PID" 2>/dev/null || true
  fi
  rm -rf "$PROFILE" 2>/dev/null || true
  exit "$status"
}
trap cleanup EXIT

if [[ -z "$CHROME" ]]; then
  echo "feed-audit: no Chrome/Chromium found (scripts/lib/headless-browser.mjs searched PATH, the" >&2
  echo "  Playwright cache and the system locations, and IMPECCABLE_BROWSER was unset." >&2
  echo "  Install a Chromium-based browser, or start one with --remote-debugging-port=${PORT}," >&2
  echo "  or export IMPECCABLE_BROWSER=/path/to/browser." >&2
  exit 1
fi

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

# Give the SPA time to fetch and paint. The title is the signal that React mounted; the extra
# settle covers lazy card paint, which is what the size rules measure.
for _ in $(seq 1 40); do
  if curl -sf --max-time 2 "http://127.0.0.1:${PORT}/json" | grep -q 'Riffle'; then
    break
  fi
  sleep 0.5
done
sleep 2

# A Chrome error page or an unrelated app on the port scans "clean" too. Require the app's own
# title, and require every URL we opened to be there.
TAB_JSON="$(curl -sf --max-time 2 "http://127.0.0.1:${PORT}/json" || true)"
if ! printf '%s' "$TAB_JSON" | grep -Eq '"title":[[:space:]]*"[^"]*Riffle'; then
  echo "feed-audit: ${BASE_URL} did not render the Riffle app; refusing to scan it." >&2
  printf '%s' "$TAB_JSON" | grep -o '"title":[[:space:]]*"[^"]*"' | head -1 | sed 's/^/feed-audit: page reported /' >&2 || true
  exit 1
fi
if ! printf '%s' "$TAB_JSON" | grep -qF "$BASE_URL"; then
  echo "feed-audit: ${BASE_URL} is not an open tab; refusing to scan something else." >&2
  exit 1
fi

# --target is a URL fragment: it selects which open tabs get scanned. Deriving it from the audited
# URLs keeps the gate honest when it points somewhere other than localhost.
TARGET_HOST="$(printf '%s' "$BASE_URL" | sed -E 's#^[a-z]+://##; s#[:/].*##')"
[[ -n "$TARGET_HOST" ]] || TARGET_HOST="localhost"

echo "feed-audit: scanning ${BASE_URL} via CDP ${PORT} (target ${TARGET_HOST})"
cd "$ROOT"
set +e
# Pinned, because the baseline is a measurement of one detector build: an unpinned npx impeccable
# resolves whatever the registry serves today, so "the gate is green" would silently mean a
# different rule set than the one FEED_AUDIT_BASELINE.md describes. Resolved from the local cache
# when present so a run does not depend on the registry being reachable.
# --cdp attaches to the page Chrome already has open, so the viewport comes from the browser
# window (--window-size above), not from a flag here. `--viewport` is for URL scans: passing it
# alongside --cdp makes the CLI treat its value as a positional target and exit 1 with
# "--cdp scans the page of a running app and takes no file or URL targets".
if [[ -n "$IMPECCABLE_SRC" ]]; then
  node "$IMPECCABLE_SRC" detect --cdp "$PORT" --target "$TARGET_HOST"
else
  npx --yes "impeccable@${IMPECCABLE_VERSION}" detect --cdp "$PORT" --target "$TARGET_HOST"
fi
code=$?
set -e
case $code in
  0) echo "feed-audit: clean — no findings." ;;
  2) echo "feed-audit: findings present (see above)." ;;
  *) echo "feed-audit: harness failure (exit ${code})." ;;
esac
exit $code
