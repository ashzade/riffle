/**
 * story: e04s01 — the post-deploy smoke checks the routes it claims to check.
 *
 * `scripts/run-smoke.sh` is vendored and correct on its own terms, but the repo had no checks file, so
 * nothing proved a deployed container answers. Two things about the runner shaped this test:
 *
 * 1. When a checks file exists, the runner reads `base_url:` **from the file** and ignores its `[url]`
 *    argument (scripts/run-smoke.sh:205 only consults BASE_URL in the no-file fallback). The task's
 *    anti-vacuity command — `run-smoke.sh http://127.0.0.1:9 smoke-checks.yaml` — would therefore have
 *    smoked port 8080 and reported a green proof for a check that never touched the closed port. So
 *    every run here rewrites `base_url:` in a temp copy; the URL under test is the URL actually used.
 * 2. `content_signal` is matched with `grep -qiE`, so it must be an ERE the real response satisfies —
 *    which is why the assertions run against the real server, not against a fixture of my own making.
 *
 * A vacuous smoke is worse than no smoke: it is a green "deployed service is healthy" that never made
 * a request. These tests fail if a route moves, if a signal stops matching, or if the file stops
 * checking anything at all.
 */
// story: e04s01
import assert from 'node:assert/strict';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const CHECKS_FILE = path.join(REPO_ROOT, 'smoke-checks.yaml');
const RUNNER = path.join(REPO_ROOT, 'scripts', 'run-smoke.sh');

/** Free loopback port, chosen by the OS so parallel suites cannot collide. */
async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address() as net.AddressInfo;
      srv.close(() => resolve(port));
    });
  });
}

interface SmokeRun {
  code: number | null;
  out: string;
}

/**
 * Run the vendored runner against a copy of the checks file whose base_url points at `baseUrl`.
 *
 * Synchronous on purpose: the first version of this spawned the runner and polled `exitCode` while
 * blocking the event loop with Atomics.wait, so the 'data' listeners never fired and every assertion
 * about the report — which route passed, which signal missed — was made against an empty string.
 * `execFileSync` drains the pipes itself, so `out` is what the smoke actually printed.
 */
function runSmoke(baseUrl: string, dir: string, source = CHECKS_FILE, rewriteSignal?: string): SmokeRun {
  const file = path.join(dir, `smoke-checks-${path.basename(dir)}-${Math.random().toString(36).slice(2)}.yaml`);
  let body = fs
    .readFileSync(source, 'utf8')
    .split('\n')
    .map((line) => (/^base_url:/.test(line) ? `base_url: ${baseUrl}` : line))
    .join('\n');
  if (rewriteSignal) body = body.replace(/content_signal: .*/, `content_signal: ${rewriteSignal}`);
  fs.writeFileSync(file, body);
  try {
    const out = execFileSync('bash', [RUNNER, '', file], { encoding: 'utf8', timeout: 90_000, stdio: ['ignore', 'pipe', 'pipe'] });
    return { code: 0, out };
  } catch (err) {
    const e = err as { status?: number; stdout?: string; stderr?: string };
    return { code: e.status ?? -1, out: `${e.stdout ?? ''}${e.stderr ?? ''}` };
  } finally {
    fs.rmSync(file, { force: true });
  }
}

let server: ChildProcess;
let baseUrl = '';
let tmpDir = '';
/** How long the last boot took to answer `/healthz`, asserted to be well inside the wait. */
let smokeBootMs = 0;

/**
 * Per-boot-step ceiling for this run, and the wait derived from it.
 *
 * `server.ts` boots through seven `bootStep()` calls before it listens, each capped by
 * `BOOT_STEP_TIMEOUT_MS` (45 s in production). This test used to inherit that ceiling and then wait a
 * fixed 60 s, so CI runs 46446914852 and 46452231557 could — and did — report "the server never came
 * up" against a server still inside its own declared boot budget, with the log stopped at
 * `[Boot] audit log ready`: step 3 of 7, starved of CPU by six concurrent browser suites. Pinning the
 * ceiling bounds the boot; the wait is that ceiling times the step count, so the two cannot drift.
 * `tests/smokeBootBudget.test.ts` asserts the relationship.
 */
const BOOT_STEP_TIMEOUT_MS = 10_000;
const BOOT_STEPS = 7;
const SERVER_UP_TIMEOUT_MS = BOOT_STEP_TIMEOUT_MS * BOOT_STEPS + 30_000; // + process start and module graph

before(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'e04s01-smoke-'));
  const port = await freePort();
  baseUrl = `http://127.0.0.1:${port}`;
  // The real server, on a real port. Not production mode: CI runs `npm run test:coverage` before
  // `npm run build` (.github/workflows/ci.yml:50 and :53), so `dist/` does not exist at test time and
  // a production boot would fail for a reason unrelated to the smoke. The API routes are registered
  // before the Vite middleware, so this exercises the same handlers.
  //
  // `--import tsx` rather than `npx tsx`: the npx hop makes npm resolve the package on every run,
  // which under CI contention sits in front of the boot the wait is meant to cover. Same invocation
  // as scripts/deck-e2e-smoke.mjs.
  server = spawn(process.execPath, ['--import', 'tsx', 'server.ts', '--port', String(port)], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      NODE_ENV: 'development',
      PORT: String(port),
      DATA_DIR: process.env.DATA_DIR ?? tmpDir,
      BOOT_STEP_TIMEOUT_MS: String(BOOT_STEP_TIMEOUT_MS),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    // Own process group: the tsx loader runs the server in-process, so this is the group the health
    // check must not leave listening after the file finishes.
    detached: true,
  });
  let log = '';
  server.stdout?.on('data', (c) => (log += c));
  server.stderr?.on('data', (c) => (log += c));
  const started = Date.now();
  const deadline = started + SERVER_UP_TIMEOUT_MS;
  for (;;) {
    const up = await fetch(`${baseUrl}/healthz`)
      .then((r) => r.ok)
      .catch(() => false);
    if (up) break;
    assert.ok(
      Date.now() < deadline,
      `the server never came up on ${baseUrl} within ${SERVER_UP_TIMEOUT_MS}ms\n${log.slice(-1200)}`,
    );
    await new Promise((r) => setTimeout(r, 250));
  }
  // The number the failure message is compared against only means something if a real boot sits well
  // inside it; otherwise the ceiling is doing the work of a health check instead of bounding a wedge.
  smokeBootMs = Date.now() - started;
  assert.ok(
    smokeBootMs < SERVER_UP_TIMEOUT_MS / 2,
    `the server took ${smokeBootMs}ms to answer /healthz — more than half the ${SERVER_UP_TIMEOUT_MS}ms ` +
      'wait, so the budget is masking a slow boot rather than bounding a wedged dependency',
  );
});

after(() => {
  if (server?.pid) {
    try {
      process.kill(-server.pid, 'SIGKILL'); // negative pid = the whole group, grandchild included
    } catch {
      server.kill('SIGKILL');
    }
  }
  if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('post-deploy smoke (e04s01)', { timeout: 150_000 }, () => {
  test('the checks file is tracked, parses, and names both routes the story requires', () => {
    assert.ok(fs.existsSync(CHECKS_FILE), 'smoke-checks.yaml must exist at the repo root');
    const text = fs.readFileSync(CHECKS_FILE, 'utf8');
    assert.match(text, /^base_url:/m, 'the runner reads base_url from the file, not its argument');
    for (const route of ['/healthz', '/api/feed/health']) {
      // Exact value, not `includes`: control 39 renames the route to /api/feed/healthX and a substring
      // check calls that a pass. The checks file must name the route, not something that starts with it.
      assert.match(text, new RegExp(`^\\s*path:\\s*${route.replace('/', '\\/')}\\s*$`, 'm'), `the checks file must check ${route}`);
    }
    assert.match(text, /- name:/, 'every check needs a name, or the runner reports no checks at all');
  });

  test('the checks pass against a live server, and say so per route', () => {
    const { code, out } = runSmoke(baseUrl, tmpDir);
    assert.equal(code, 0, `smoke runner exited ${code}\n${out}`);
    assert.match(out, /healthz[\s\S]*PASS: HTTP 200/i, '/healthz should report a passing HTTP assertion');
    assert.match(out, /feed[\s\S]*PASS: HTTP 200/i, '/api/feed/health should report a passing HTTP assertion');
    assert.match(out, /Total: [1-9]\d* \| Passed: [1-9]\d* \| Failed: 0/, 'the summary must count real checks');
  });

  test('CI wires the runner to the deployment URL through the file, not the ignored argument', () => {
    const ci = fs.readFileSync(path.join(REPO_ROOT, '.github', 'workflows', 'ci.yml'), 'utf8');
    assert.match(ci, /run-smoke\.sh/, 'the pipeline must actually invoke the smoke runner');
    // The runner ignores argv[1] when a checks file exists, so a job that only passes the URL as an
    // argument would report green while contacting nothing. This is the assertion that makes the job
    // a control rather than prose.
    assert.match(ci, /base_url:.*DEPLOY_URL/, 'the deployment URL must reach base_url, not the argv slot');
    assert.match(ci, /if: \$\{\{ vars\.DEPLOY_URL != '' \}\}/, 'the job must skip, not fail, without a deployment');
  });

  test('anti-vacuity: a base_url that refuses connections fails the run', () => {
    // Port 9 (discard) is not listened to by anything on CI or locally; the connection is refused.
    const { code, out } = runSmoke('http://127.0.0.1:9', tmpDir);
    assert.notEqual(code, 0, 'a dead service must fail the smoke — a passing smoke here is the vacuity this story exists to prevent');
    assert.match(out, /Smoke test FAILED|Failed: [1-9]/, 'the failure must name the failed checks');
  });

  test('anti-vacuity: a signal that no longer matches the real body fails the run', () => {
    const { code, out } = runSmoke(baseUrl, tmpDir, CHECKS_FILE, 'this_string_cannot_appear_9f2c1');
    assert.notEqual(code, 0, 'a content_signal nobody satisfies must fail the run');
    assert.match(out, /does not match/, 'the runner should name the assertion that failed');
  });

  test('anti-vacuity: a moved route fails the run instead of passing on the root path', () => {
    // If `path:` were ever dropped, the runner would request base_url itself, the SPA would answer 200,
    // and the smoke would report a healthy feed route that was never requested.
    const body = fs
      .readFileSync(CHECKS_FILE, 'utf8')
      .split('\n')
      .map((l) => (/^base_url:/.test(l) ? `base_url: ${baseUrl}` : l))
      .map((l) => (l.includes('path: /api/feed/health') ? '    path: /api/feed/health-typo' : l))
      .join('\n');
    const file = path.join(tmpDir, 'moved-route.yaml');
    fs.writeFileSync(file, body);
    const { code, out } = runSmoke(baseUrl, tmpDir, file);
    fs.rmSync(file, { force: true });
    assert.notEqual(code, 0, `a 404 on a moved route must fail the smoke\n${out}`);
  });
});
