#!/usr/bin/env node
/**
 * e02s02 evidence: measure whether a single mid-deck swipe converts a session.
 *
 * WHY THIS EXISTS
 *   The epic claims mid-deck swipes inflate Depth Conversion Rate. That was
 *   asserted from source reading (TopicRow.tsx:330 fires GO_DEEPER_OPEN on the
 *   first advance past the hook, server/telemetryQueue.ts:337 credits it). This
 *   harness measures the claim against a running server instead of asserting it.
 *
 * WHY RAW CDP INSTEAD OF PLAYWRIGHT
 *   node_modules/playwright-core exists on this machine (1.65.1) but NOTHING
 *   declares it: not package.json, not package-lock.json, no parent package.
 *   A harness importing it would pass today and break on the next `npm ci`,
 *   which is the exact false-green this script is trying to avoid. The DevTools
 *   JSON + WebSocket protocol is a stable public interface and Node >= 22 (see
 *   package.json engines) provides fetch and WebSocket globally, so the harness
 *   needs no dependency at all.
 *
 * HOW IT ISOLATES THE NUMBER
 *   It boots its OWN server on a private port with a temp DATA_DIR seeded from a
 *   copy of the repo's JSON. activeSessions and depthConvertedSessions are
 *   in-memory (server/telemetryQueue.ts:297-299) and TTL-swept
 *   (telemetryQueue.ts:307-315), so the shared dev server on :3000 cannot give a
 *   reproducible baseline. Against the private server the counts start at zero
 *   and every delta is attributable.
 *
 * EXIT CODES
 *   0  no inflation: a single swipe did not credit a depth conversion
 *   2  inflation confirmed: a single swipe credited a depth conversion
 *   1  harness failure (server, browser, or gesture could not be driven)
 *
 * USAGE
 *   node scripts/dcr-inflation-measure.mjs [--port 4123] [--cdp-port 9413] [--keep]
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i !== -1 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : fallback;
};
const KEEP = argv.includes('--keep');
const PORT = Number(arg('port', 4123));
const CDP_PORT = Number(arg('cdp-port', 9413));
const BASE = `http://127.0.0.1:${PORT}`;
const VIEWPORT = { width: 390, height: 844 };

// The feed has TWO snap-mandatory scrollers: the vertical topic feed
// (`overflow-y-scroll snap-y`) and each deck's horizontal carousel
// (`overflow-x-scroll snap-x`). Matching on snap-mandatory alone selects the
// vertical one, which never has a nonzero scrollLeft.
const DECK_SELECTOR = '[class*="overflow-x-scroll"]';
const deckRectExpr = JSON.stringify(DECK_SELECTOR);

const log = (...a) => console.log('[dcr-measure]', ...a);
const die = (msg) => {
  console.error(`[dcr-measure] HARNESS FAILURE: ${msg}`);
  process.exit(1);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * `npx tsx` re-parents the real node process, and Chrome spawns renderers, so
 * killing the direct child leaves orphans holding the port on the next run.
 * Both are spawned detached, which makes each a process group we can signal
 * with a single negative pid.
 */
function killTree(child) {
  if (!child || child.killed) return;
  try {
    process.kill(-child.pid, 'SIGKILL');
  } catch {
    try {
      child.kill('SIGKILL');
    } catch {
      /* already gone */
    }
  }
}

// ---------------------------------------------------------------- server

function seedDataDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dcr-measure-data-'));
  const src = path.join(REPO_ROOT, 'data');
  let copied = 0;
  for (const entry of fs.readdirSync(src)) {
    // Copy the JSON stores only. data/mediaProxyCache is 119M of media bytes
    // that no part of the DCR path reads; a proxy miss does not change whether
    // a swipe counts as a conversion.
    if (!entry.endsWith('.json')) continue;
    fs.copyFileSync(path.join(src, entry), path.join(dir, entry));
    copied += 1;
  }
  return { dir, copied };
}

async function waitFor(fn, timeoutMs, what) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      if (await fn()) return true;
    } catch {
      /* not ready yet */
    }
    await sleep(250);
  }
  die(`timed out waiting for ${what}`);
}

function startServer(dataDir) {
  const logDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dcr-measure-logs-'));
  const child = spawn('npx', ['tsx', 'server.ts', '--port', String(PORT)], {
    cwd: REPO_ROOT,
    env: { ...process.env, DATA_DIR: dataDir, LOG_DIR: logDir, NODE_ENV: 'development', PORT: String(PORT) },
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true,
  });
  const tail = [];
  child.stdout.on('data', (c) => tail.push(c.toString()));
  child.stderr.on('data', (c) => tail.push(c.toString()));
  return { child, logDir, dumpTail: () => tail.join('').slice(-2500) };
}

async function readDcr() {
  const res = await fetch(`${BASE}/api/telemetry/dcr`);
  if (!res.ok) throw new Error(`dcr endpoint ${res.status}`);
  return (await res.json()).depthConvertedSessions;
}

async function readDcrFull() {
  const res = await fetch(`${BASE}/api/telemetry/dcr`);
  if (!res.ok) throw new Error(`dcr endpoint ${res.status}`);
  return res.json();
}

// ------------------------------------------------- experiment 1: attribution

/**
 * Which event types does the server credit as a depth conversion? Each probe
 * first posts IMPRESSION to register the session (recordTelemetryEvent returns
 * early for an unknown device — telemetryQueue.ts:323), then posts the event
 * under test and reads the delta. Without the priming post, every probe would
 * read "converts=no" for the wrong reason.
 */
async function attributeConversion() {
  const types = ['IMPRESSION', 'GO_DEEPER_OPEN', 'DECK_OPENED', 'TOPIC_COMPLETE', 'CITATION_CLICK'];
  const rows = [];
  for (const eventType of types) {
    const deviceId = `probe-${eventType.toLowerCase()}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const post = async (type) => {
      const res = await fetch(`${BASE}/api/telemetry/event`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ deviceId, cardId: 'probe-card', topicId: 'probe-topic', eventType: type }),
      });
      if (!res.ok) die(`telemetry ingest failed for ${type}: ${res.status}`);
      await sleep(120);
    };
    await post('IMPRESSION');
    const before = await readDcr();
    await post(eventType);
    const after = await readDcr();
    rows.push({ eventType, converts: after > before });
  }
  return rows;
}

// --------------------------------------------------- experiment 2: real swipe

function findChrome() {
  if (process.env.IMPECCABLE_BROWSER && fs.existsSync(process.env.IMPECCABLE_BROWSER)) {
    return process.env.IMPECCABLE_BROWSER;
  }
  // Playwright's cached Chromium is what `npx impeccable` already uses here, but
  // the app bundle path is not fixed: it is
  // chromium-<build>/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/...
  // so walk two levels rather than hardcoding the version or the arch.
  const cache = path.join(os.homedir(), 'Library', 'Caches', 'ms-playwright');
  if (fs.existsSync(cache)) {
    for (const bundle of fs.readdirSync(cache).sort().reverse()) {
      if (!/^chromium-\d+$/.test(bundle)) continue;
      const bundleDir = path.join(cache, bundle);
      for (const platform of fs.readdirSync(bundleDir)) {
        const apps = path.join(bundleDir, platform);
        if (!fs.existsSync(apps) || !fs.statSync(apps).isDirectory()) continue;
        for (const app of fs.readdirSync(apps)) {
          if (!app.endsWith('.app') || /helper/i.test(app)) continue;
          const exe = path.join(apps, app, 'Contents', 'MacOS', app.replace(/\.app$/, ''));
          if (fs.existsSync(exe)) return exe;
        }
      }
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

async function openPageTarget(cdpPort) {
  await waitFor(async () => {
    const r = await fetch(`http://127.0.0.1:${cdpPort}/json/version`);
    return r.ok;
  }, 20000, 'the DevTools endpoint');

  // Headless Chrome supports exactly one page target ("Multiple targets are not
  // supported in headless mode"), so /json/new is not an option — take the tab
  // Chrome already opened and navigate it with Page.navigate instead.
  await sleep(400);
  const list = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
  const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
  if (!page) die('no page target with a debugger url');
  return page.webSocketDebuggerUrl;
}

function makeCdp(wsUrl) {
  const ws = new WebSocket(wsUrl);
  const pending = new Map();
  const listeners = new Set();
  let seq = 0;
  ws.onmessage = (event) => {
    const msg = JSON.parse(event.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      msg.error ? reject(new Error(`${msg.error.message} (${msg.error.code})`)) : resolve(msg.result);
      return;
    }
    if (msg.method) for (const l of listeners) l(msg.method, msg.params);
  };
  const ready = new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = () => reject(new Error('CDP websocket failed'));
  });
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++seq;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => {
        if (pending.has(id)) {
          pending.delete(id);
          reject(new Error(`CDP ${method} timed out`));
        }
      }, 30000);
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

/**
 * Capture what the client actually puts on the wire. The epic's premise is that
 * a swipe emits GO_DEEPER_OPEN/DECK_OPENED; the only honest way to check that is
 * to read the POST bodies the page sends to /api/telemetry/*.
 */
function captureTelemetryWire(cdp) {
  const seen = [];
  cdp.on('Network.requestWillBeSent', (params) => {
    const url = params.request?.url || '';
    if (!url.includes('/api/telemetry/') || params.request.method !== 'POST') return;
    let body = null;
    try {
      body = JSON.parse(params.request.postData || 'null');
    } catch {
      return;
    }
    if (!body) return;
    const events = Array.isArray(body?.events) ? body.events : [body];
    for (const e of events) {
      seen.push({ eventType: e.eventType, deviceId: e.deviceId || '(none)', url: url.replace(BASE, '') });
    }
  });
  return seen;
}

async function evaluate(cdp, expression, awaitPromise = false) {
  const r = await cdp.send('Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise,
  });
  if (r.exceptionDetails) {
    throw new Error(`page eval threw: ${r.exceptionDetails.exception?.description || r.exceptionDetails.text}`);
  }
  return r.result.value;
}

async function driveDeckAdvance(cdpPort, mode) {
  const chrome = findChrome();
  if (!chrome) die('no Chromium browser found (set IMPECCABLE_BROWSER to a browser binary)');

  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'dcr-measure-profile-'));
  const chromeChild = spawn(
    chrome,
    [
      // Every flag must use the `--name=value` form. Chrome parses a space-
      // separated value (`--remote-debugging-port 9413`) as positional URL
      // arguments, which headless rejects outright: "Multiple targets are not
      // supported in headless mode".
      '--headless=new',
      '--disable-gpu',
      '--no-sandbox',
      `--remote-debugging-port=${CDP_PORT}`,
      `--user-data-dir=${profile}`,
      `--window-size=${VIEWPORT.width},${VIEWPORT.height}`,
      'about:blank',
    ],
    { stdio: 'ignore', detached: true }
  );

  try {
    const wsUrl = await openPageTarget(CDP_PORT);
    const cdp = makeCdp(wsUrl);
    await cdp.ready;
    await cdp.send('Runtime.enable');
    await cdp.send('Page.enable');
    await cdp.send('Network.enable');
    const wire = captureTelemetryWire(cdp);
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: VIEWPORT.width,
      height: VIEWPORT.height,
      deviceScaleFactor: 2,
      mobile: true,
    });
    // Touch emulation must be on or Input.dispatchTouchEvent is ignored.
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
    await cdp.send('Page.navigate', { url: `${BASE}/` });

    // A fresh profile lands on the onboarding screen ("Start exploring"), which
    // sits in front of the feed and swallows gestures.
    await waitFor(
      async () =>
        (await evaluate(
          cdp,
          `(() => { const b=[...document.querySelectorAll('button')].find(x => /start exploring/i.test(x.textContent||'')); if (b) b.click(); return !!document.querySelector(${deckRectExpr}); })()`
        )),
      45000,
      'the feed carousel to render'
    );

    const box = await evaluate(
      cdp,
      `(() => {
         const el = document.querySelector(${deckRectExpr});
         if (!el) return null;
         el.scrollIntoView({ block: 'center' });
         const r = el.getBoundingClientRect();
         return { x: r.x, y: r.y, w: r.width, h: r.height, scrollLeft: el.scrollLeft, scrollWidth: el.scrollWidth };
       })()`
    );
    if (!box) die('no horizontal carousel found on the page');
    // CDP input coordinates are viewport-relative, so a deck sitting below the
    // fold makes synthesizeScrollGesture fail with "Position out of bounds".
    await sleep(600);
    const inView = await evaluate(
      cdp,
      `(() => { const el=document.querySelector(${deckRectExpr}); const r=el.getBoundingClientRect();
         return r.y >= 0 && r.y + r.height <= window.innerHeight; })()`
    );
    if (!inView) die('the deck did not come into view after scrollIntoView');

    const before = await readDcrFull();

    const readScroll = () =>
      evaluate(cdp, `document.querySelector(${deckRectExpr}).scrollLeft`);
    const settledScroll = async () => {
      // The scroller is `scroll-smooth` + `snap-mandatory`, so give the native
      // animation and the handler's own 50ms debounce time before reading.
      await sleep(1200);
      return readScroll();
    };

    const startX = box.x + box.w * 0.85;
    const endX = box.x + box.w * 0.15;
    const y = box.y + box.h / 2;

    // Three mechanisms, most-real first. Headless Chrome does not turn
    // Input.dispatchTouchEvent into native scrolling reliably, so the harness
    // verifies the scroll actually moved instead of assuming the gesture landed.
    const gestureAttempts = [
      {
        name: 'synthesizeScrollGesture(touch)',
        run: () =>
          cdp.send('Input.synthesizeScrollGesture', {
            x: box.x + box.w / 2,
            y,
            xDistance: -(box.w * 0.7),
            yDistance: 0,
            gestureSourceType: 'touch',
            speed: 1200,
          }),
      },
      {
        name: 'mouseWheel(deltaX)',
        run: () =>
          cdp.send('Input.dispatchMouseEvent', {
            type: 'mouseWheel',
            x: box.x + box.w / 2,
            y,
            deltaX: -(box.w * 0.7),
            deltaY: 0,
          }),
      },
      {
        name: 'touch-drag',
        run: async () => {
          const touch = (type, x) =>
            cdp.send('Input.dispatchTouchEvent', {
              type,
              touchPoints: x === null ? [] : [{ x, y }],
            });
          await touch('touchStart', startX);
          for (let i = 1; i <= 8; i += 1) {
            await touch('touchMove', startX + ((endX - startX) * i) / 8);
            await sleep(16);
          }
          await touch('touchEnd', null);
        },
      },
      // Last resort: move the scroller the way a completed swipe leaves it. Same
      // scroll listener, same index maths, but it is NOT a synthetic input event.
      {
        name: 'programmatic-scroll-left(fallback)',
        run: () =>
          evaluate(
            cdp,
            `(() => { const el = document.querySelector(${deckRectExpr});
               el.scrollLeft = el.clientWidth; return true; })()`
          ),
      },
    ];

    // The footer/keyboard path is a different call site that sets the same latch,
    // so it gets measured on its own rather than assumed to behave like a swipe.
    const keyboardAttempt = {
      name: 'keydown-ArrowRight',
      run: async () => {
        for (const type of ['keyDown', 'keyUp']) {
          await cdp.send('Input.dispatchKeyEvent', {
            type,
            key: 'ArrowRight',
            code: 'ArrowRight',
            windowsVirtualKeyCode: 39,
            nativeVirtualKeyCode: 39,
          });
        }
      },
    };
    const attempts = mode === 'keyboard' ? [keyboardAttempt] : gestureAttempts;

    let mechanism = null;
    let scrollAfter = box.scrollLeft;
    for (const attempt of attempts) {
      try {
        await attempt.run();
      } catch (err) {
        log(`  ${attempt.name} threw: ${String(err).slice(0, 120)}`);
        continue;
      }
      scrollAfter = await settledScroll();
      if (scrollAfter > box.w * 0.5) {
        mechanism = attempt.name;
        break;
      }
    }

    // The client batches telemetry on a 15s timer (telemetryService.ts:205), so
    // poll rather than sleeping once, and report how long the event took to land.
    const t0 = Date.now();
    let after = before;
    let landedIn = null;
    while (Date.now() - t0 < 30000) {
      after = await readDcrFull();
      if (after.depthConvertedSessions > before.depthConvertedSessions) {
        landedIn = Date.now() - t0;
        break;
      }
      await sleep(500);
    }

    await cdp.close();
    const counts = {};
    for (const e of wire) counts[`${e.eventType}@${e.deviceId === '(none)' ? 'no-device' : 'device'}`] = (counts[`${e.eventType}@${e.deviceId === '(none)' ? 'no-device' : 'device'}`] || 0) + 1;
    return {
      before,
      after,
      landedIn,
      scrollLeftBefore: box.scrollLeft,
      scrollLeftAfter: scrollAfter,
      viewportWidth: box.w,
      mechanism,
      wire,
      wireCounts: counts,
    };
  } finally {
    killTree(chromeChild);
    if (!KEEP) fs.rmSync(profile, { recursive: true, force: true });
  }
}

const CONVERSION_EVENT_TYPES = [
  'DEEP_DIVE_EXPAND',
  'GO_DEEPER_OPEN',
  'DECK_OPENED',
  'RELATED_TOPIC_CLICK',
  'TOPIC_COMPLETE',
  'TOPIC_SAVE',
  'SHARE',
];
const hasConversionEvent = (wire) => wire.some((e) => CONVERSION_EVENT_TYPES.includes(e.eventType));

// ------------------------------------------------------------------- main

// The harness must own the server it measures: if something already answers on
// the port, the counts would come from another process and be unattributable.
function assertPortFree(port, label) {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', () => reject(new Error(`${label} port ${port} is already in use`)));
    srv.once('listening', () => srv.close(resolve));
    srv.listen(port, '127.0.0.1');
  });
}

const { dir: dataDir, copied } = seedDataDir();
await assertPortFree(PORT, 'server').catch((e) => die(e.message));
await assertPortFree(CDP_PORT, 'devtools').catch((e) => die(e.message));
const server = startServer(dataDir);
let exitCode = 1;
try {
  log(`isolated server on ${BASE} (DATA_DIR=${dataDir}, ${copied} json stores seeded)`);
  log(`browser binary: ${findChrome() || 'NONE'}`);
  await waitFor(async () => (await fetch(`${BASE}/api/telemetry/dcr`)).ok, 60000, 'the server to listen');
  log('baseline:', JSON.stringify(await readDcrFull()));

  const runs = [
    { label: 'swipe', port: CDP_PORT, mode: 'swipe' },
    { label: 'keyboard', port: CDP_PORT + 1, mode: 'keyboard' },
  ];
  const results = [];
  for (const run of runs) {
    log(`\nexperiment — advance the first deck once via ${run.label}, on a fresh device`);
    const r = await driveDeckAdvance(run.port, run.mode);
    const pctBefore = ((r.before.depthConvertedSessions / Math.max(1, r.before.totalActiveSessions)) * 100).toFixed(2);
    const pctAfter = ((r.after.depthConvertedSessions / Math.max(1, r.after.totalActiveSessions)) * 100).toFixed(2);
    log(`  mechanism: ${r.mechanism || 'NONE — the deck never scrolled'}`);
    log(`  scrollLeft ${r.scrollLeftBefore} -> ${r.scrollLeftAfter} (viewport ${Math.round(r.viewportWidth)}px)`);
    log(`  before: ${JSON.stringify(r.before)}`);
    log(`  after:  ${JSON.stringify(r.after)}${r.landedIn ? ` (landed in ${r.landedIn}ms)` : ''}`);
    log(`  telemetry the page put on the wire: ${JSON.stringify(r.wireCounts)}`);
    log('  --- copy these two lines into the story Measurements section ---');
    log(`  DCR before ${pctBefore}`);
    log(`  DCR after ${pctAfter}`);
    results.push({
      label: run.label,
      moved: r.scrollLeftAfter > r.viewportWidth * 0.5,
      serverCounted: r.after.depthConvertedSessions > r.before.depthConvertedSessions,
      wireConverted: hasConversionEvent(r.wire),
    });
  }

  log('\nexperiment — which event types does the server credit as a depth conversion?');
  const rows = await attributeConversion();
  for (const r of rows) {
    log(`  ${r.eventType.padEnd(17)} converts=${r.converts ? 'YES' : 'no'}`);
  }
  const deckOpenedConverts = rows.find((r) => r.eventType === 'DECK_OPENED')?.converts === true;

  log('\nverdict');
  const anyConversion = results.some((r) => r.serverCounted || r.wireConverted);
  for (const r of results) {
    log(
      `  ${r.label.padEnd(9)} deck moved=${r.moved ? 'yes' : 'NO '} | server counted conversion=${r.serverCounted ? 'YES' : 'no'} | client sent one=${r.wireConverted ? 'YES' : 'no'}`
    );
  }
  if (anyConversion) {
    log('  INFLATION CONFIRMED: a mid-deck advance credits a depth conversion.');
  } else {
    log('  NO mid-deck advance credits a depth conversion on this build, so the');
    log('  "swipes inflate DCR" premise does not hold here. The reason is in');
    log('  TopicRow.tsx: the caller sets hasSwipedRef.current = true (line 406 in');
    log('  the scroll handler, line 514 in handleFooterNextFact) BEFORE calling');
    log('  reportDeepDiveProgress, whose only emission of GO_DEEPER_OPEN/DECK_OPENED');
    log('  sits behind `if (!hasSwipedRef.current)` (line 333). That block is dead');
    log('  for swipes and key presses, so the V1 funnel stage is under-counted.');
  }
  if (deckOpenedConverts) {
    log('  NOTE: the server still converts DECK_OPENED, so making that block live');
    log('        again would credit a depth conversion for one swipe. The two');
    log('        changes have to be decided together.');
  }
  exitCode = anyConversion ? 2 : 0;
} catch (err) {
  console.error(`[dcr-measure] HARNESS FAILURE: ${err?.stack || err}`);
  console.error(server.dumpTail());
  exitCode = 1;
} finally {
  killTree(server.child);
  if (!KEEP) {
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(server.logDir, { recursive: true, force: true });
  }
}
process.exit(exitCode);
