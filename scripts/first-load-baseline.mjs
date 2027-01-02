#!/usr/bin/env node
/**
 * e14s01-t1 baseline: reproduce MOBILE-USER-TEST finding 2 on the current build.
 * Isolated server (temp DATA_DIR seeded from repo JSON, DECK_AUTOREIMPORT=0),
 * headless Chromium 390x844 DPR 3 touch, fresh profile. No interaction after
 * the feed renders: samples scrollHeight at 0s/10s/30s idle, plus network
 * request/byte totals and image natural-vs-display widths.
 * Usage: node scripts/first-load-baseline.mjs [--port 4137] [--cdp-port 9437] [--out <md>]
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  evaluate, killChrome, launchHeadlessChrome, makeCdp, openPageTarget, waitForPage,
} from './lib/headless-browser.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const arg = (n, fb) => {
  const i = argv.indexOf(`--${n}`);
  return i !== -1 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : fb;
};
const PORT = Number(arg('port', 4137));
const CDP_PORT = Number(arg('cdp-port', 9437));
const BASE = `http://127.0.0.1:${PORT}`;
const OUT = arg('out', path.join(REPO_ROOT, 'specs/verifications/FIRST-LOAD-BASELINE-2026-12-31.md'));
const SHOT = arg('screenshot', '');
const log = (...a) => console.log('[first-load-baseline]', ...a);
const die = (m) => { console.error(`[first-load-baseline] HARNESS FAILURE: ${m}`); process.exit(1); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function killTree(child) {
  if (!child || child.killed) return;
  try { process.kill(-child.pid, 'SIGKILL'); } catch { try { child.kill('SIGKILL'); } catch {} }
}
function assertPortFree(port, label) {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', () => reject(new Error(`${label} port ${port} is already in use`)));
    srv.once('listening', () => srv.close(resolve));
    srv.listen(port, '127.0.0.1');
  });
}
function seedDataDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'first-load-baseline-data-'));
  for (const e of fs.readdirSync(path.join(REPO_ROOT, 'data'))) {
    if (e.endsWith('.json')) fs.copyFileSync(path.join(REPO_ROOT, 'data', e), path.join(dir, e));
  }
  return dir;
}
function startServer(dataDir) {
  const logDir = fs.mkdtempSync(path.join(os.tmpdir(), 'first-load-baseline-logs-'));
  const child = spawn('npx', ['tsx', 'server.ts', '--port', String(PORT)], {
    cwd: REPO_ROOT,
    env: { ...process.env, DATA_DIR: dataDir, LOG_DIR: logDir, NODE_ENV: process.env.FIRST_LOAD_PRODUCTION === '1' ? 'production' : 'development', PORT: String(PORT), DECK_AUTOREIMPORT: '0' },
    stdio: ['ignore', 'pipe', 'pipe'], detached: true,
  });
  const tail = [];
  child.stdout.on('data', (c) => tail.push(c.toString()));
  child.stderr.on('data', (c) => tail.push(c.toString()));
  return { child, logDir, dumpTail: () => tail.join('').slice(-2500) };
}
async function waitFor(fn, timeoutMs, what) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) { try { if (await fn()) return; } catch {} await sleep(250); }
  throw new Error(`timed out after ${timeoutMs}ms waiting for ${what}`);
}

const SCROLLER = '[class*="overflow-y-scroll"]';

const dataDir = seedDataDir();
let serverLogDir = null;
await assertPortFree(PORT, 'server').catch((e) => die(e.message));
await assertPortFree(CDP_PORT, 'devtools').catch((e) => die(e.message));
const server = startServer(dataDir);
serverLogDir = server.logDir;
let chromeHandle = null, cdp = null;
try {
  log(`isolated server on ${BASE} (DATA_DIR=${dataDir}, DECK_AUTOREIMPORT=0)`);
  await waitFor(async () => (await fetch(`${BASE}/api/health`)).ok || (await fetch(`${BASE}/`)).ok, 90000, 'server to listen');
  chromeHandle = launchHeadlessChrome(CDP_PORT, { width: 390, height: 844 });
  const wsUrl = await openPageTarget(CDP_PORT);
  cdp = makeCdp(wsUrl);
  await cdp.ready;
  await cdp.send('Runtime.enable'); await cdp.send('Page.enable'); await cdp.send('Network.enable');
  const requests = new Map(); // requestId -> {url, type, method, status, encoded, decoded}
  cdp.on('Network.requestWillBeSent', (p) => requests.set(p.requestId, { url: p.request.url, type: p.type, method: p.request.method, status: null, encoded: null, decoded: null }));
  cdp.on('Network.responseReceived', (p) => {
    const r = requests.get(p.requestId); if (r) { r.status = p.response.status; r.mime = p.response.mimeType; r.fromDiskCache = p.response.fromDiskCache; }
  });
  cdp.on('Network.loadingFinished', (p) => {
    const r = requests.get(p.requestId); if (r) { r.encoded = p.encodedDataLength; r.decoded = p.decodedDataLength; }
  });
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
  const tNav = Date.now();
  await cdp.send('Page.navigate', { url: `${BASE}/` });
  // Onboarding gate: click Start scrolling once, then wait for the feed scroller.
  await waitForPage(cdp,
    `(() => { const b=[...document.querySelectorAll('button')].find(x => /start (exploring|scrolling)/i.test(x.textContent||'')); if (b) b.click(); return !!document.querySelector(${JSON.stringify(SCROLLER)}); })()`,
    60000, 'feed scroller to render',
  );
  // Idle clock starts when feed scroller exists; sample immediately, then 10s/30s.
  const sample = () => evaluate(cdp, `(() => {
    const el = document.querySelector(${JSON.stringify(SCROLLER)});
    return { scrollHeight: el ? el.scrollHeight : null, clientHeight: el ? el.clientHeight : null,
      childCount: el ? el.children.length : 0, scrollTop: el ? el.scrollTop : null }; })()`);
  const imgSample = () => evaluate(cdp, `(() => [...document.images].map(i => ({
    src: i.currentSrc || i.src, naturalWidth: i.naturalWidth, naturalHeight: i.naturalHeight,
    displayWidth: i.getBoundingClientRect().width, complete: i.complete })).filter(i => i.naturalWidth > 0))()`);
  const at0 = await sample();
  await sleep(10000); const at10 = await sample();
  if (SHOT) {
    const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(SHOT, Buffer.from(shot.data, 'base64'));
    log(`screenshot written to ${SHOT}`);
  }
  await sleep(20000); const at30 = await sample();
  const images = await imgSample();
  const reqs = [...requests.values()];
  const bytes = (k) => reqs.reduce((s, r) => s + (r[k] ?? 0), 0);
  const byType = {};
  for (const r of reqs) byType[r.type] = (byType[r.type] || 0) + 1;
  const imgReqs = reqs.filter((r) => r.type === 'Image');
  const apiReqs = reqs.filter((r) => r.url.includes('/api/'));
  const failures = reqs.filter((r) => r.status && r.status >= 400);
  const summary = { navToFeedMs: Date.now() - tNav, at0, at10, at30, images, byType,
    requestCount: reqs.length, encodedBytes: bytes('encoded'), decodedBytes: bytes('decoded'),
    imageRequests: imgReqs.length, imageEncodedBytes: imgReqs.reduce((s, r) => s + (r.encoded ?? 0), 0),
    apiRequestCount: apiReqs.length, failures: failures.map((r) => ({ url: r.url, status: r.status })) };
  log(JSON.stringify(summary, null, 2));
  const fmt = (n) => n == null ? '—' : n.toLocaleString('en-US');
  const date = new Date().toISOString().slice(0, 10);
  const md = `# First-load baseline — e14s01-t1

Measured ${date} on current \`main\` build (isolated server, temp \`DATA_DIR\` seeded from repo JSON,
\`DECK_AUTOREIMPORT=0\`, headless Chromium 390×844, DPR 3, touch emulation, fresh profile, no
interaction after the feed rendered). Harness: \`scripts/first-load-baseline.mjs\`.
Idle clock starts when the feed scroller first renders; samples at 0s/10s/30s.

## Summary

| Metric | Value |
|---|---|
| Navigation → feed scroller | ${summary.navToFeedMs} ms |
| Requests before first interaction (30 s idle) | ${summary.requestCount} |
| Bytes transferred, encoded (30 s) | ${fmt(summary.encodedBytes)} (${(summary.encodedBytes / 1048576).toFixed(2)} MiB) |
| Bytes transferred, decoded (30 s) | ${fmt(summary.decodedBytes)} (${(summary.decodedBytes / 1048576).toFixed(2)} MiB) |
| Requests by type | ${Object.entries(byType).map(([k, v]) => `${k}: ${v}`).join(', ')} |
| Image requests | ${summary.imageRequests} (${fmt(summary.imageEncodedBytes)} encoded bytes) |
| API requests | ${summary.apiRequestCount} |
| Failed responses (≥400) | ${summary.failures.length}${summary.failures.length ? ': ' + JSON.stringify(summary.failures) : ''} |

## Idle scrollHeight growth

| t | scrollHeight (px) | clientHeight | children | scrollTop |
|---|---|---|---|---|
| 0 s | ${fmt(at0.scrollHeight)} | ${fmt(at0.clientHeight)} | ${at0.childCount} | ${fmt(at0.scrollTop)} |
| 10 s | ${fmt(at10.scrollHeight)} | ${fmt(at10.clientHeight)} | ${at10.childCount} | ${fmt(at10.scrollTop)} |
| 30 s | ${fmt(at30.scrollHeight)} | ${fmt(at30.clientHeight)} | ${at30.childCount} | ${fmt(at30.scrollTop)} |

Growth 0→30 s: ${fmt((at30.scrollHeight ?? 0) - (at0.scrollHeight ?? 0))} px (${((at30.scrollHeight ?? 0) / Math.max(1, at0.scrollHeight ?? 1)).toFixed(2)}×, ≈${(((at30.scrollHeight ?? 0) - (at0.scrollHeight ?? 0)) / Math.max(1, at30.clientHeight ?? 1)).toFixed(1)} viewport heights).

## Images: natural (served) width vs display width

| Served width (px) | Display width (px CSS) | Device px at DPR 3 | Ratio served/display | src |
|---|---|---|---|---|
${images.map((i) => `| ${i.naturalWidth} | ${Math.round(i.displayWidth)} | ${Math.round(i.displayWidth * 3)} | ${(i.naturalWidth / Math.max(1, i.displayWidth)).toFixed(2)}× | \`${i.src.slice(0, 160)}\` |`).join('\n') || '| — | — | — | — | no loaded images at 30 s |'}

## Verdict vs finding 2 (pre-e13: 111 req / ~3.9 MB / 6× 960 px / 1688→13504 px)

Recorded from the run above; re-scope before tuning if the pattern no longer reproduces.
`;
  fs.writeFileSync(OUT, md);
  log(`wrote ${OUT}`);
} catch (err) {
  console.error(`[first-load-baseline] HARNESS FAILURE: ${err?.stack || err}`);
  console.error(server.dumpTail());
  process.exitCode = 1;
} finally {
  try { cdp?.close(); } catch {}
  if (chromeHandle) killChrome(chromeHandle);
  killTree(server.child);
  fs.rmSync(dataDir, { recursive: true, force: true });
  if (serverLogDir) fs.rmSync(serverLogDir, { recursive: true, force: true });
}
