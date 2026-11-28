#!/usr/bin/env bash
# story: e01s01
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
# A cold `tsx server.ts` + Vite boot can answer slower than a dead port takes to refuse, so the
# preflight wait is operator-tunable. Default 10s; the doc for this gate promises the same knob.
FEED_AUDIT_TIMEOUT="${FEED_AUDIT_TIMEOUT:-10}"

# Preflight: the detector only criticises what it can see. With nothing answering, the
# browser renders its own error page, the scan finds no anti-patterns in it, and the gate reports
# a clean feed. A green gate over a dead server is worse than no gate, so check before spawning.
if ! curl -sf --max-time "$FEED_AUDIT_TIMEOUT" -o /dev/null "$BASE_URL"; then
  echo "feed-audit: no server answering at ${BASE_URL}." >&2
  echo "feed-audit: start it with \`npm run dev\`, or point FEED_AUDIT_URL at the running app." >&2
  exit 1
fi

# One browser discovery for the repo: scripts/lib/headless-browser.mjs is what the render-contract
# suite and CI already use. The previous local `find | head -1` searched by filename alone, so it
# could land on a Crashpad handler or a GPU helper — an executable that is not a browser. What the
# cache holds is machine-dependent (this machine's browser set changed mid-session when the
# puppeteer caches were cleared), so no count is claimed here; the resolver picks the first path that
# is an executable file, and the suite pins that a missing browser exits 1.
CHROME=""
if [[ -f "${ROOT}/scripts/lib/headless-browser.mjs" ]]; then
  # The path travels in the environment, not inside the evaluated source. Interpolating it (import
  # '${ROOT}/...') put an unchecked string into JS code, where a checkout path containing a quote
  # would have been syntax — or code — rather than a filename. pathToFileURL keeps it a path.
  CHROME="$(FEED_AUDIT_RESOLVER="${ROOT}/scripts/lib/headless-browser.mjs" node --input-type=module -e "
    import { pathToFileURL } from 'node:url';
    const mod = await import(pathToFileURL(process.env.FEED_AUDIT_RESOLVER).href);
    const found = mod.findChrome();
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

# Identity and mount, checked against the same tab object.
#
# Two separate greps over the whole /json blob — "some tab is titled Riffle" and "the URL appears
# somewhere in the blob" — pass when the app has any other tab open, and the second one cannot tell
# which tab carried the first. So parse the tab list and look at one tab.
#
# The title alone proves nothing about rendering: index.html hardcodes
# `<title>Riffle — Flip through the odd and wonderful.</title>` and nothing in src/ assigns
# document.title, so a shell whose bundle crashed or whose deck fetch failed still reports the right
# title. That shell has no feed surface, and React renders the feed inside <main> (src/App.tsx:1353)
# while index.html ships none, so the presence of <main> is the mount signal. The detector sees an
# empty page, finds nothing to criticise, and the gate would otherwise print "clean" over a dead
# app — the exact failure shape the preflight above exists to close, reached from another direction.
feed_page_state() {
  FEED_AUDIT_PORT="$PORT" FEED_AUDIT_TARGET="$BASE_URL" node --input-type=module -e '
    const port = process.env.FEED_AUDIT_PORT;
    const want = (process.env.FEED_AUDIT_TARGET || "").replace(/\/+$/, "");
    const tabs = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
    const page = tabs.find((t) => t.type === "page" && (t.url || "").replace(/\/+$/, "") === want);
    if (!page) {
      console.log("no-tab");
      process.exit(0);
    }
    if (!/Riffle/.test(page.title || "")) {
      console.log(`wrong-app\t${page.title || "(untitled)"}`);
      process.exit(0);
    }
    const ws = new WebSocket(page.webSocketDebuggerUrl);
    const evaluate = (expression) =>
      new Promise((resolve, reject) => {
        ws.addEventListener("open", () =>
          ws.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression, returnByValue: true } })),
        );
        ws.addEventListener("message", (event) => {
          const msg = JSON.parse(String(event.data));
          if (msg.id === 1) resolve(msg.result?.result?.value);
        });
        ws.addEventListener("error", () => reject(new Error("cdp websocket failed")));
      });
    const mounted = await evaluate("Boolean(document.querySelector(\"main\"))");
    ws.close();
    console.log(mounted ? "mounted" : "unmounted");
  ' 2>/dev/null || echo "probe-failed"
}

STATE="probe-failed"
for _ in $(seq 1 40); do
  STATE="$(feed_page_state)"
  [[ "${STATE%%$'\t'*}" == "mounted" ]] && break
  sleep 0.5
done
# Settle for lazy card paint, which is what the size rules measure.
sleep 2

case "${STATE%%$'\t'*}" in
  mounted)
    ;;
  wrong-app)
    echo "feed-audit: ${BASE_URL} is not the Riffle app; refusing to scan it." >&2
    echo "feed-audit: page reported ${STATE#*$'\t'}" >&2
    exit 1
    ;;
  no-tab)
    echo "feed-audit: ${BASE_URL} is not an open tab; refusing to scan something else." >&2
    exit 1
    ;;
  unmounted)
    echo "feed-audit: ${BASE_URL} answered but never rendered the feed surface (no <main>); refusing to scan an unmounted shell." >&2
    exit 1
    ;;
  *)
    echo "feed-audit: could not inspect the page at ${BASE_URL} over CDP; refusing to guess." >&2
    exit 1
    ;;
esac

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
  # Anything else is the harness, not the feed: an unexpected detector code, or npx failing to
  # resolve the pin. Normalise to 1 so 0/1/2 stay the whole contract the docs describe.
  *) echo "feed-audit: harness failure (detector exited ${code}); reporting as exit 1." >&2; code=1 ;;
esac
exit $code
