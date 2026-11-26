/**
 * e03s01 — runtime proof that no card renders a blank media plate.
 *
 * Every component in `src/components/cards` is mounted against media that fails inside
 * the browser, and the paint is sampled through CDP: a card whose media died must show a
 * gradient plate of two or more distinct OPAQUE stops covering the box that media vacated.
 * Sheens and scrims cover the same box, so a looser predicate would let a flattened card
 * pass. Two invariants are easy to break and easy to miss:
 *   - failure is observed from listeners recorded in the fixture, not from the live DOM,
 *     because `RiffleMediaViewer` unmounts the element it failed on;
 *   - the card set comes from the filesystem, so a new card without a mount here is an
 *     omission, not a passing test.
 *
 * Design, premise corrections and mutation evidence:
 * specs/epics/e03-media-robustness-trust/e03s01-media-render-contract.md
 * The predicate itself lives in ./fixtures/renderContractPage.ts.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { createServer as createViteServer, type ViteDevServer } from 'vite';

import { SAMPLE_EXPRESSION, type Sample } from './fixtures/renderContractPage.ts';

import {
  evaluate,
  findChrome,
  killChrome,
  launchHeadlessChrome,
  makeCdp,
  openPageTarget,
  waitForPage,
} from '../scripts/lib/headless-browser.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CARDS_DIR = path.join(REPO_ROOT, 'src', 'components', 'cards');
const FIXTURE = path.join(REPO_ROOT, 'tests', 'fixtures', 'mediaRenderContract.entry.tsx');
const FIXTURE_URL_PATH = '/tests/fixtures/media-render-contract.html';
const BUDGET_MS = 25_000;
// Consecutive identical, unfinished samples before the harness accepts that the plate
// is not coming and lets the assertions report the blank slide.
const STALL_POLLS = 6;

const isCi = (): boolean => process.env.GITHUB_ACTIONS === 'true';

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

/**
 * Every card type the app ships, derived from the filesystem.
 *
 * This is what stops a fifth card being skipped silently: the list is not a
 * hand-maintained fixture, so adding `src/components/cards/FooCard.tsx` makes the
 * coverage assertion below fail until the fixture mounts it.
 */
function shippedCardComponents(): string[] {
  return fs
    .readdirSync(CARDS_DIR)
    .filter((f) => f.endsWith('.tsx'))
    .map((f) => f.replace(/\.tsx$/, ''))
    .sort();
}

/** The card names the fixture mounts, read from the fixture source. */
function fixtureMountedCards(): string[] {
  const src = fs.readFileSync(FIXTURE, 'utf8');
  const block = src.slice(src.indexOf('const CARDS: Record<string'));
  const names = [...block.matchAll(/^\s{2}([A-Z][A-Za-z]+):\s*\(\)/gm)].map((m) => m[1]);
  return [...new Set(names)].sort();
}

// Node's default per-test timeout is 30s. A cold Vite dev server plus the first paint
// can exceed that on a shared CI runner, and a harness that times out is read as a
// flaky test rather than as an environment problem.
describe('media render contract (e03s01)', { timeout: 180_000 }, () => {
  // Coverage of the fixture against the shipped card set needs no browser, so it
  // runs everywhere and is the guard that a new card cannot be skipped silently.
  test('every shipped card type is mounted by the render fixture', () => {
    const shipped = shippedCardComponents();
    const mounted = fixtureMountedCards();
    assert.ok(shipped.length >= 4, `expected at least 4 card components, found ${shipped.length}`);
    const missing = shipped.filter((n) => !mounted.includes(n));
    assert.deepEqual(
      missing,
      [],
      `card components with no render-contract coverage: ${missing.join(', ')}. ` +
        'Mount them in tests/fixtures/mediaRenderContract.entry.tsx.',
    );
  });

  const browser = findChrome();
  if (!browser) {
    const message =
      'no Chromium browser found — media render contract needs a real browser to resolve ' +
      'the plate gradient (set IMPECCABLE_BROWSER=/path/to/chrome to run it here)';
    // In CI this is a failure: a suite that silently skips its media assertions is
    // exactly the hole this story exists to close.
    assert.ok(!isCi(), message);
    test.skip(message);
    return;
  }

  let vite: ViteDevServer;
  let chrome: { child: unknown; profile: string; executable: string };
  let cdp!: ReturnType<typeof makeCdp>;
  let baseUrl: string;

  before(async () => {
    // The real Vite pipeline serves the fixture, so the plate is compiled by the same
    // Tailwind pass the app ships. A pre-built `dist` would be a second thing to keep
    // in sync, and the coverage harness must not depend on build ordering.
    vite = await createViteServer({
      root: REPO_ROOT,
      configFile: path.join(REPO_ROOT, 'vite.config.ts'),
      logLevel: 'silent',
      server: { port: await freePort(), host: '127.0.0.1' },
    });
    await vite.listen();
    const viteUrl = vite.resolvedUrls?.local[0];
    assert.ok(viteUrl, 'vite dev server did not report a local URL');
    baseUrl = `${viteUrl.replace(/\/$/, '')}${FIXTURE_URL_PATH}`;

    const cdpPort = await freePort();
    chrome = launchHeadlessChrome(cdpPort);
    cdp = makeCdp(await openPageTarget(cdpPort));
    await cdp.ready;
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Network.enable');
    // Media is wrapped into /api/proxy-* by getProxiedImageUrl. Failing those (and any
    // stray request for the dead host) makes the failure deterministic without ever
    // reaching the network, so the suite stays offline.
    await cdp.send('Fetch.enable', {
      patterns: [
        { urlPattern: '*/api/proxy-*', requestStage: 'Request' },
        { urlPattern: '*media.invalid*', requestStage: 'Request' },
      ],
    });
    cdp.on('Fetch.requestPaused', async (params: { requestId: string }) => {
      try {
        await cdp.send('Fetch.failRequest', {
          requestId: params.requestId,
          errorReason: 'AddressUnreachable',
        });
      } catch {
        /* the request may already have been handled */
      }
    });
    await cdp.send('Page.navigate', { url: baseUrl });
    await waitForPage(cdp, 'window.__e03s01Ready === true', 45_000, 'the render fixture to mount');
  });

  after(async () => {
    if (cdp) cdp.close();
    if (chrome) killChrome(chrome as Parameters<typeof killChrome>[0]);
    await vite?.close();
  });

/** React committed and the deck box gave every slide a real viewport-sized box. */
function cardsAreMounted(samples: Sample[]): boolean {
  return samples.length > 0 && samples.every((s) => s.cardBox.h > 0);
}

/**
 * Every card with media has had all of it reported as failed. Waiting for this — rather
 * than for a card count — keeps the harness honest when a card type is added or a media
 * rung stops being reached.
 */
function mediaAttemptsHaveFailed(samples: Sample[]): boolean {
  const withMedia = samples.filter((s) => s.attemptedMedia > 0);
  return cardsAreMounted(samples) && withMedia.every((s) => s.failedMedia.length === s.attemptedMedia);
}

/**
 * The state under test: every gradient resolved to real colours, and every failed element
 * is covered by a multi-stop plate. Until this holds, a blank reading is a race rather than
 * a defect, so `sample()` keeps polling.
 */
function platesArePainted(samples: Sample[]): boolean {
  return (
    samples.length > 0 &&
    samples.every(
      (s) =>
        s.unresolvedGradients.length === 0 &&
        s.slidePlates.length > 0 &&
        s.failedMedia.every((m) => m.plate !== null && m.stops >= 2),
    )
  );
}

/**
 * Sample the paint, retrying until the slide is in the state under test.
   *
   * "In the state under test" means every media element the browser attempted has
   * failed and the plate has actually painted over the box it vacated. Cards animate
   * their entrance, so a sample taken the instant the failure lands can catch the
   * plate mid-layout; retrying until it paints is what makes this deterministic rather
   * than a race. A plate that never paints is the failure this story is about, so the
   * loop exits on the budget and the assertions report the last sample.
   */
  async function sample(): Promise<Sample[]> {
    // A fresh window per call: if one assertion runs out its budget, the next must
    // still get a real sample rather than an empty list that misreports every card.
    const until = Date.now() + BUDGET_MS;
    let last: Sample[] = [];
    let prevSig = '';
    let stalls = 0;
    while (Date.now() < until) {
      last = (await evaluate(cdp, SAMPLE_EXPRESSION)) as Sample[];
      if (mediaAttemptsHaveFailed(last) && platesArePainted(last)) return last;
      // Stable-but-broken means the plate is never coming: stop waiting and let the
      // assertions name the blank card, instead of burning 25s once per card.
      const sig = JSON.stringify(last);
      stalls = sig === prevSig ? stalls + 1 : 0;
      prevSig = sig;
      if (cardsAreMounted(last) && stalls >= STALL_POLLS) return last;
      await new Promise((r) => setTimeout(r, 250));
    }
    // The budget is gone. Return the last sample so the assertions below report
    // which card stayed blank, rather than a generic timeout.
    return last;
  }

  test('media fails for the mounted slides, at the browser level', async () => {
    const samples = await sample();
    if (process.env.E03_DEBUG) console.log(JSON.stringify(samples, null, 1));
    const withMedia = samples.filter((s) => s.attemptedMedia > 0);
    assert.ok(
      withMedia.length >= 2,
      'expected at least 2 slides that mount media (an image slide and a video slide), got ' +
        withMedia.length +
        '. If a card stopped rendering media, drop it from the fixture rather than relaxing this.',
    );
    for (const s of withMedia) {
      assert.equal(
        s.failedMedia.length,
        s.attemptedMedia,
        `${s.name}: only ${s.failedMedia.length} of ${s.attemptedMedia} media elements failed — ` +
          'the stub must fail every URL, or a plate is being sampled next to real artwork',
      );
      assert.deepEqual(
        s.loadedMedia,
        [],
        `${s.name}: ${s.loadedMedia.length} media element(s) painted successfully — the fixture is ` +
          'not offline, so the fallback chain was never exercised',
      );
    }
  });

  // One named test per shipped card type, enumerated from the filesystem rather than
  // from a list maintained here: a card added to src/components/cards arrives in this
  // suite's test list under its own name, and cannot be quietly uncovered.
  for (const name of shippedCardComponents()) {
    test(`${name}: paints a gradient plate, never a void`, async () => {
      const sample_ = (await sample()).find((s) => s.name === name);
      assert.ok(
        sample_,
        `${name} was not sampled — the fixture does not mount it, so the card has no render contract. ` +
          'Mount it in tests/fixtures/mediaRenderContract.entry.tsx.',
      );
      const s = sample_ as Sample;

      assert.deepEqual(
        s.unresolvedGradients,
        [],
        `${s.name}: gradients painted with unresolved var() stops — the class is real, the paint is not`,
      );

      assert.ok(
        s.slidePlates.length > 0,
        `${s.name}: nothing paints a multi-stop opaque gradient over at least half of the ` +
          `${s.cardBox.w}x${s.cardBox.h} slide (background ${s.backgroundColor}, best gradient ` +
          `coverage ${s.bestPlateCoverage}). This is the blank plate the epic forbids.`,
      );

      for (const m of s.failedMedia) {
        assert.ok(
          m.plate,
          `${s.name}: ${m.tag} for ${m.src} failed and no plate covers the ${m.slot.w}x${m.slot.h} ` +
            `box it left behind (card background ${s.backgroundColor}, best plate coverage ` +
            `${s.bestPlateCoverage}). The slide is a void where artwork should be.`,
        );
        assert.ok(
          m.stops >= 2,
          `${s.name}: the plate behind ${m.tag} has ${m.stops} colour stop(s) — ` +
            `${String(m.plate).slice(0, 140)} — a plate is a gradient, not a fill`,
        );
      }
    });
  }

  test('the failed video slide reaches its terminal state and still paints', async () => {
    const twist = (await sample()).find((s) => s.name === 'StatementTwistCard');
    assert.ok(twist, 'StatementTwistCard missing from the fixture');
    assert.ok(
      twist.terminal || twist.failedMedia.length > 0,
      'StatementTwistCard neither reported media unavailable nor failed its video, so the ' +
        'terminal rung was never reached and this assertion proves nothing',
    );
    assert.ok(
      twist.slidePlates.length > 0,
      `StatementTwistCard is blank in the failed state (background ${twist.backgroundColor})`,
    );
  });
});
