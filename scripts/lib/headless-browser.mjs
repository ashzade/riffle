/**
 * Shared headless-browser plumbing for the browser-driven harnesses in this repo.
 *
 * WHY THIS EXISTS
 *   Two harnesses already drive Chromium over the DevTools protocol:
 *   `scripts/feed-audit.sh` (its `find_chrome`) and
 *   `scripts/dcr-inflation-measure.mjs` (its `findChrome`). Story e03s01 needs a third
 *   consumer — the render contract in `tests/mediaRenderContract.test.ts` — and its
 *   constraints forbid writing a second JavaScript copy of the same lookup. This module is
 *   that lookup, moved out of the DCR harness verbatim and imported by both callers.
 *
 * WHY RAW CDP INSTEAD OF A DECLARED DEPENDENCY
 *   `node_modules/playwright-core` may exist on a developer machine but NOTHING declares
 *   it — not package.json, not package-lock.json. A harness importing it would pass today
 *   and break on the next `npm ci`. The DevTools JSON + WebSocket protocol is a stable
 *   public interface and Node >= 22 (see package.json engines) provides `fetch` and
 *   `WebSocket` globally, so a browser harness needs no dependency at all. That reasoning
 *   is recorded in `scripts/dcr-inflation-measure.mjs`; the tests share it here.
 */

/** Default ceiling for a single CDP request. Callers that evaluate long-running expressions pass their own. */
export const CDP_REQUEST_TIMEOUT_MS = 30_000;

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Locate a Chromium-based browser binary, or null when the machine has none.
 *
 * Resolution order:
 *   1. `IMPECCABLE_BROWSER` — an explicit override any harness must honour.
 *   2. Playwright's cached Chromium, which `npx impeccable` and `playwright install` put
 *      in a per-platform cache. Neither the bundle directory (`chromium-<build>`) nor the
 *      platform directory inside it is fixed, so walk two levels rather than hardcoding a
 *      version, an architecture or an OS.
 *   3. A `google-chrome` / `chromium` / `chromium-browser` on PATH — the CI shape.
 */
const EXE_NAMES = ['chrome', 'chromium', 'headless_shell'];

/** Where Playwright unpacks browsers on this OS. */
function playwrightCacheDirs() {
  const home = os.homedir();
  if (process.platform === 'darwin') return [path.join(home, 'Library', 'Caches', 'ms-playwright')];
  if (process.platform === 'win32') {
    const local = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    return [path.join(local, 'ms-playwright')];
  }
  return [process.env.PLAYWRIGHT_BROWSERS_PATH, path.join(home, '.cache', 'ms-playwright')]
    .filter((d) => typeof d === 'string' && d !== '');
}

/**
 * Resolve the launchable binary inside one Playwright bundle. macOS ships a `.app`, Linux
 * and Windows a bare executable, and `.app` directories contain helper binaries that must
 * not be launched, so the shape is probed rather than assumed.
 */
function bundleExecutable(bundleDir) {
  for (const platformDir of fs.readdirSync(bundleDir)) {
    const platform = path.join(bundleDir, platformDir);
    if (!fs.statSync(platform).isDirectory()) continue;
    for (const entry of fs.readdirSync(platform)) {
      if (entry.endsWith('.app') && !/helper/i.test(entry)) {
        const exe = path.join(platform, entry, 'Contents', 'MacOS', entry.replace(/\.app$/, ''));
        if (fs.existsSync(exe)) return exe;
      }
      if (EXE_NAMES.includes(entry.toLowerCase()) || EXE_NAMES.some((n) => entry.toLowerCase() === `${n}.exe`)) {
        return path.join(platform, entry);
      }
    }
    // `chrome-linux64/` nests one level deeper than the older `chrome-linux/` layout.
    for (const nested of fs.readdirSync(platform)) {
      const exe = path.join(platform, nested, 'chrome');
      if (fs.existsSync(exe)) return exe;
    }
  }
  return null;
}

export function findChrome() {
  if (process.env.IMPECCABLE_BROWSER && fs.existsSync(process.env.IMPECCABLE_BROWSER)) {
    return process.env.IMPECCABLE_BROWSER;
  }
  for (const cache of playwrightCacheDirs()) {
    if (!fs.existsSync(cache)) continue;
    for (const bundle of fs.readdirSync(cache).sort().reverse()) {
      if (!/^chromium-\d+$/.test(bundle)) continue;
      const found = bundleExecutable(path.join(cache, bundle));
      if (found) return found;
    }
  }
  for (const name of ['google-chrome', 'chromium', 'chromium-browser']) {
    const hit = (process.env.PATH || '')
      .split(path.delimiter)
      .map((d) => path.join(d, name))
      .find((p) => fs.existsSync(p));
    if (hit) return hit;
  }
  return null;
}

/**
 * The browsers this process launched, and the handlers that release them.
 *
 * `killChrome` only runs when a harness reaches its own teardown. A gate that kills the harness
 * instead — `run-story-verify.sh` enforces a per-directive budget with `timeout`, and CI cancels a
 * red run the same way — leaves Chromium alive holding its CDP port, because it was spawned
 * `detached: true` and so sits in its own process group. The next harness to ask for that port then
 * finds "a browser we did not launch is already answering on CDP port NNNN" and refuses to grade it,
 * which is the correct refusal: it cannot prove the browser is the fixture's. One leaked run
 * therefore turns every later a11y gate red until someone hunts the PID by hand.
 *
 * The browser is the harness's resource, so the harness releases it on every way a harness can end.
 * Handlers are installed once: re-installing per launch would stack one listener per browser.
 */
const launched = new Set();
let reapHandlersInstalled = false;

function reapAll() {
  for (const handle of launched) killChrome(handle);
  launched.clear();
}

function installReapHandlersOnce() {
  if (reapHandlersInstalled) return;
  reapHandlersInstalled = true;
  process.on('exit', reapAll);
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    process.on(signal, () => {
      reapAll();
      // Restore the default disposition and re-raise, so the exit status still names the signal
      // that arrived rather than looking like a clean exit. This removes *every* listener for the
      // signal, not just ours: another handler in the same process (a test runner's own SIGINT
      // shutdown, say) is stripped before it can run. That is the price of re-raising here, and it
      // is the correct trade for a harness whose one job is to release a browser.
      process.removeAllListeners(signal);
      process.kill(process.pid, signal);
    });
  }
}

/**
 * Launch headless Chromium and return the child plus its profile directory.
 *
 * Every flag uses the `--name=value` form: Chrome parses a space-separated value
 * (`--remote-debugging-port 9413`) as positional URL arguments, which headless
 * rejects outright with "Multiple targets are not supported in headless mode".
 */
export function launchHeadlessChrome(cdpPort, { width = 390, height = 844 } = {}) {
  const chrome = findChrome();
  if (!chrome) {
    throw new Error(
      'no Chromium browser found (set IMPECCABLE_BROWSER to a browser binary, or install Chrome)',
    );
  }
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'riffle-cdp-profile-'));
  const child = spawn(
    chrome,
    [
      '--headless=new',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-gpu',
      '--no-sandbox',
      `--remote-debugging-port=${cdpPort}`,
      `--user-data-dir=${profile}`,
      `--window-size=${width},${height}`,
      'about:blank',
    ],
    { stdio: 'ignore', detached: true },
  );
  const handle = { child, profile, executable: chrome };
  installReapHandlersOnce();
  launched.add(handle);
  // A Chromium that died on its own should not be reaped again: once the pid is gone it can be recycled,
  // and signalling it would hit an unrelated process group. The prune runs on the child's `exit` event, so
  // it needs the event loop; the residual window is a child that dies while the loop is blocked *and* whose
  // pid is recycled before the loop resumes — vanishingly small, and `killChrome` swallows ESRCH either way.
  child.once('exit', () => launched.delete(handle));
  return handle;
}

/** Kill a detached Chromium process group and drop its temp profile. */
export function killChrome({ child, profile }) {
  try {
    process.kill(-child.pid, 'SIGKILL');
  } catch {
    /* already gone */
  }
  try {
    fs.rmSync(profile, { recursive: true, force: true });
  } catch {
    /* already gone */
  }
}

/** Wait for the DevTools endpoint and return the page target's websocket URL. */
export async function openPageTarget(cdpPort, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${cdpPort}/json/list`);
      if (res.ok) {
        const list = await res.json();
        const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
        if (page) return page.webSocketDebuggerUrl;
      }
    } catch {
      /* endpoint not up yet */
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`no CDP page target on port ${cdpPort}`);
}

/**
 * Minimal DevTools protocol client: request/response by id plus event
 * subscription. Node >= 22 provides WebSocket globally, so this needs no
 * dependency.
 */
export function makeCdp(wsUrl) {
  const ws = new WebSocket(wsUrl);
  const pending = new Map();
  const listeners = new Set();
  let seq = 0;
  ws.onmessage = (event) => {
    const msg = JSON.parse(event.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject, timer } = pending.get(msg.id);
      pending.delete(msg.id);
      // The watchdog outlives the round trip unless it is disarmed here: a caller that
      // polls — every sample in the render contract does — would otherwise stack a fresh
      // 30s timer per request and hold the event loop open after its own test finished.
      clearTimeout(timer);
      msg.error
        ? reject(new Error(`${msg.error.message} (${msg.error.code})`))
        : resolve(msg.result);
      return;
    }
    if (msg.method) for (const l of listeners) l(msg.method, msg.params);
  };
  const ready = new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = () => reject(new Error('CDP websocket failed'));
  });
  // `timeoutMs` is per-call because one CDP method can be a page navigation and another can be an
  // expression that drives a whole fixture: the attribution contract's open pass polls six runs and
  // legitimately outlives a request-level default. A single hard-coded ceiling there means the *transport*
  // decides the outcome of a test about application state (BUG-2026-11-28T22-10-00Z).
  const send = (method, params = {}, timeoutMs = CDP_REQUEST_TIMEOUT_MS) =>
    new Promise((resolve, reject) => {
      const id = ++seq;
      ws.send(JSON.stringify({ id, method, params }));
      const timer = setTimeout(() => {
        if (pending.delete(id)) {
          reject(new Error(`CDP ${method} timed out after ${timeoutMs}ms`));
        }
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
    });
  const on = (method, cb) => {
    const handler = (m, params) => {
      if (m === method) cb(params);
    };
    listeners.add(handler);
    return () => listeners.delete(handler);
  };
  return { ready, send, on, close: () => ws.close() };
}

/** Evaluate an expression in the page and return its value. */
export async function evaluate(cdp, expression, timeoutMs = CDP_REQUEST_TIMEOUT_MS) {
  const r = await cdp.send(
    'Runtime.evaluate',
    { expression, awaitPromise: true, returnByValue: true },
    timeoutMs,
  );
  if (r.exceptionDetails) {
    throw new Error(`evaluate: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
  }
  return r.result.value;
}

/** Poll an in-page predicate until it is truthy or the budget runs out. */
export async function waitForPage(cdp, expression, timeoutMs, what) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await evaluate(cdp, expression)) return;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`timed out after ${timeoutMs}ms waiting for ${what}`);
}
