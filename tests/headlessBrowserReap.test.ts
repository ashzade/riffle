/**
 * BUG-2026-12-03T01-25-43Z — a browser orphaned by a killed run must not poison the next one.
 *
 * `launchHeadlessChrome` spawns Chromium `detached: true`, so the browser is the leader of its own
 * process group and outlives the harness whenever that harness dies by a signal the library does not
 * handle — `SIGKILL`, which is what `timeout` escalates to and what an outer runner uses on a hung
 * `npm test`. The registry `reapAll` walks is a `Set` in process memory, so the survivor is invisible
 * to every later run: it keeps answering the CDP port, and `assertPortFree` in a11y-instrument.mjs
 * rightly refuses to grade a browser it did not launch. The refusal is correct; the poisoning is not.
 *
 * Three cases, in order of what they protect:
 *   1. the hazard itself, then the reclaim that removes it;
 *   2. a profile whose owner is alive — a concurrent run must never have its browser taken;
 *   3. a stale claim whose recorded browser pid has been recycled onto an unrelated live process —
 *      the sweep may drop the directory, but signalling that pid would kill a stranger.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { reapOrphanedBrowsers } from '../scripts/lib/headless-browser.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HARNESS = path.join(REPO_ROOT, 'tests', 'fixtures', 'orphan-browser-harness.mjs');
const PROFILE_PREFIX = 'riffle-cdp-profile-';
const CLAIM_FILE = 'harness-claim.json';

/** Everything this file made that could still be holding a browser, torn down whatever fails. */
const cleanup: Array<{ chromePid: number; profile: string }> = [];
after(() => {
  for (const { chromePid, profile } of cleanup) {
    // `kill(0)` and `kill(-0)` mean "every process I may signal", which includes this test run: a
    // planted profile with no browser must be removed by directory only. The first draft of this hook
    // passed 0 here and the run died with SIGKILL and no reported failure — exit 137, tally `fail 0`,
    // the same silent-cancel shape scripts/run-tests.sh exists to catch.
    if (Number.isInteger(chromePid) && chromePid > 0) {
      try {
        process.kill(-chromePid, 'SIGKILL');
      } catch {
        /* already gone */
      }
      try {
        process.kill(chromePid, 'SIGKILL');
      } catch {
        /* already gone */
      }
    }
    fs.rmSync(profile, { recursive: true, force: true });
  }
});

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM means the process exists and belongs to someone else: still alive for our purposes.
    return (err as { code?: string })?.code === 'EPERM';
  }
};

const cdpAnswers = async (port: number): Promise<boolean> => {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(1200) });
    return res.ok;
  } catch {
    return false;
  }
};

const waitUntil = async (fn: () => Promise<boolean>, ms: number, what: string) => {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (await fn()) return true;
    await new Promise((r) => setTimeout(r, 120));
  }
  assert.fail(`timed out after ${ms}ms waiting for ${what}`);
};

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      srv.close(() => resolve(typeof addr === 'object' && addr ? addr.port : 0));
    });
  });
}

/** Write a profile directory carrying a claim, so a case can name its owner without launching Chrome. */
function plantedProfile({ harnessPid, chromePid }: { harnessPid: number; chromePid: number }) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), PROFILE_PREFIX));
  fs.writeFileSync(path.join(profile, CLAIM_FILE), JSON.stringify({ harnessPid, chromePid, profile }));
  return profile;
}

/** A pid that is guaranteed dead: a child we reaped, so `kill(pid, 0)` says ESRCH. */
async function deadPid(): Promise<number> {
  const child = spawn(process.execPath, ['-e', ''], { stdio: 'ignore' });
  const pid = child.pid;
  assert.ok(Number.isInteger(pid) && (pid ?? 0) > 0, 'the helper child must have a pid to reap');
  await new Promise((resolve) => child.once('exit', resolve));
  assert.equal(isAlive(pid!), false, 'a reaped child must report as not alive');
  return pid!;
}

test('a browser orphaned by a SIGKILLed harness survives, and a later launch reclaims it', async () => {
  const port = await freePort();
  const helper = spawn(process.execPath, [HARNESS, String(port)], { stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = '';
  helper.stderr.on('data', (chunk) => {
    stderr += String(chunk);
  });

  const announced = await new Promise<string>((resolve, reject) => {
    let buf = '';
    helper.stdout.on('data', (chunk) => {
      buf += String(chunk);
      const nl = buf.indexOf('\n');
      if (nl >= 0) resolve(buf.slice(0, nl));
    });
    helper.once('exit', (code) =>
      reject(new Error(`harness died (code ${code}) before announcing a browser: ${stderr.slice(-400)}`)),
    );
  });
  const claim = JSON.parse(announced) as { chromePid?: unknown; profile?: unknown };
  const chromePid = Number(claim.chromePid);
  const profile = String(claim.profile ?? '');
  assert.ok(Number.isInteger(chromePid) && chromePid > 1, `fixture announced a usable browser pid: ${announced}`);
  assert.ok(path.basename(profile).startsWith(PROFILE_PREFIX),
    `fixture profile is outside this library's namespace: ${profile}`);
  cleanup.push({ chromePid, profile });

  await waitUntil(() => cdpAnswers(port), 25000, 'the fixture browser to answer CDP');
  assert.equal(fs.existsSync(path.join(profile, CLAIM_FILE)), true,
    'the profile must carry a durable claim, since an in-memory Set cannot outlive the process');

  // Kill the harness the way a budget overrun does. No handler can run: SIGKILL is not deliverable.
  helper.kill('SIGKILL');
  await new Promise((resolve) => helper.once('exit', resolve));

  assert.equal(isAlive(chromePid), true,
    'the detached browser is expected to outlive a SIGKILLed harness — that survival is the defect');
  assert.equal(await cdpAnswers(port), true, 'the orphan must still own the CDP port');

  const reaped = reapOrphanedBrowsers();
  assert.ok(reaped.includes(profile),
    `the sweep must reclaim the orphan's profile (got ${JSON.stringify(reaped)})`);
  await waitUntil(async () => !(await cdpAnswers(port)), 10000,
    'the reclaimed port to stop answering, which is what lets the next run preflight clean');
  // BUG-2026-12-09T22-13-18Z: the SIGKILLed group leaves the browser dead at once (the port silence
  // above proves it), but `kill(pid, 0)` reports an unreaped zombie as alive and the reaper runs on the
  // kernel's schedule. Zero grace here failed 3/3 loaded CI runs while the same tree passed standalone;
  // the adjacent stale-claim test already carries a settle window for this exact trap. A browser still
  // ANSWERING fails the waitUntil above, never here — the grace cannot hide a living process.
  await waitUntil(async () => !isAlive(chromePid), 5000,
    'the orphan pid to be reaped (a zombie still reports alive to kill(pid, 0))');
  assert.equal(fs.existsSync(profile), false, 'its profile directory must be dropped');
});

test('a profile whose harness is alive is left alone', () => {
  const mine = plantedProfile({ harnessPid: process.pid, chromePid: process.pid });
  cleanup.push({ chromePid: 0, profile: mine });

  const reaped = reapOrphanedBrowsers();
  assert.ok(!reaped.includes(mine), 'a live owner means a concurrent harness, not an orphan');
  assert.equal(fs.existsSync(mine), true, 'the running harness still needs its profile');
});

test('a stale claim whose browser pid was recycled is dropped without signalling the stranger', async () => {
  // A detached sleeper is the stranger: it is a process-group leader, so a blind `kill(-pid, SIGKILL)`
  // would really take it down. The sweep has to prove the pid is Chrome before touching it.
  const stranger = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 120000)'], {
    stdio: 'ignore',
    detached: true,
  });
  stranger.unref();
  const strangerPid = stranger.pid ?? 0;
  assert.ok(strangerPid > 1, 'the decoy process must have a pid to be recycled onto');
  const gone = await deadPid();
  const stale = plantedProfile({ harnessPid: gone, chromePid: strangerPid });
  cleanup.push({ chromePid: strangerPid, profile: stale });

  const reaped = reapOrphanedBrowsers();
  assert.ok(reaped.includes(stale), 'a claim with a dead owner is stale and its directory must go');
  assert.equal(fs.existsSync(stale), false, 'the reclaimed profile directory is removed');
  // A signal that was sent but not yet acted on is indistinguishable from one that was never sent: the
  // target is a zombie, and `kill(pid, 0)` reports zombies as alive. Without this settle window the
  // assertion passed against a mutation that really did signal the stranger, so it proved nothing.
  await new Promise((resolve) => setTimeout(resolve, 600));
  assert.equal(isAlive(strangerPid), true,
    'the pid in the claim now belongs to an unrelated process; signalling it would kill a stranger');
});
