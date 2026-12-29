/**
 * story: e03s01 — runtime proof that no card renders a blank media plate.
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
/**
 * How long a single card may take to reach its designed fallback. Every assertion is
 * evaluated against the *last* sample inside this window, so a card that never gets there
 * is reported as the blank slide it is rather than timing out unnamed.
 */
const BUDGET_MS = 25_000;
// Consecutive identical, unfinished samples before the harness accepts that the plate
// is not coming and lets the assertions report the blank slide.
const STALL_POLLS = 6;
/**
 * How long a hung card may take to give up. RiffleMediaViewer's poster watchdog is 8s, and
 * the first timeout retries the *unproxied* URL before failing — which can hang for another
 * 8s — so one grace window is not the real bound. Video slides add their own 10s first.
 */
const WATCHDOG_MS = 39_000;
/**
 * A test's own ceiling: its sample budget plus the round trip to mount the page. Set per
 * test because node:test bounds a `describe` timeout across the whole suite *including*
 * `before`, so a suite-level ceiling turns a real blank card into one opaque timeout that
 * names no card — the opposite of what this file is for.
 */
const testTimeout = (budgetMs: number): number => budgetMs + 20_000;

const PROXY_PATTERNS = [
  { urlPattern: '*/api/proxy-*', requestStage: 'Request' },
  { urlPattern: '*media.invalid*', requestStage: 'Request' },
];

/**
 * `rgb()`/`rgba()` as Chromium serialises them, and `oklch()` — Tailwind v4's
 * colour space, which Chromium reports for utility colours. An oklch() with
 * no alpha channel is opaque by definition; alpha below 0.9 is not a fill either way.
 */
function isOpaqueColor(color: string): boolean {
  const oklch = /^oklch\(([^)]+)\)$/.exec(color.trim());
  if (oklch) {
    const parts = oklch[1].split(/\s+/).filter(Boolean);
    if (parts.length <= 3) return true;
    const alpha = Number.parseFloat(parts[3]);
    return Number.isNaN(alpha) ? true : alpha >= 0.9;
  }
  const m = /^rgba?\(([^)]+)\)$/.exec(color.trim());
  if (!m) return false;
  const parts = m[1].split(/[\s,/]+/).filter(Boolean);
  if (parts.length <= 3) return true;
  const alpha = Number.parseFloat(parts[3]);
  return Number.isNaN(alpha) ? true : alpha >= 0.9;
}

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
  const from = src.indexOf('const CARDS: Record<string');
  const block = from === -1 ? '' : src.slice(from, src.indexOf('\n};', from));
  const names = [...block.matchAll(/^\s{2}([A-Z][A-Za-z]+):\s*\(\)/gm)].map((m) => m[1]);
  return [...new Set(names)].sort();
}

// Ceiling for the whole suite: the 45s mount plus every test at its own ceiling. A run
// that exceeds this is the harness failing, not a card, so it is sized to never happen.
describe('media render contract (e03s01)', { timeout: 45_000 + 8 * testTimeout(BUDGET_MS) }, () => {
  // Coverage of the fixture against the shipped card set needs no browser, so it
  // runs everywhere and is the guard that a new card cannot be skipped silently.
  test('every shipped card type is mounted by the render fixture', { timeout: 10_000 }, () => {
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
  /**
   * What the browser was told to do with dead media. `fail` ends the request at the network
   * layer; `stall` leaves it pending forever, which is the only way to reach the component's
   * own give-up timers (see the hang test).
   */
  let interceptMode: 'fail' | 'stall' = 'fail';
  /** requests the browser paused and never answered — the hang path's own evidence */
  let stalledCount = 0;
  /** URLs this run actually intercepted, so a changed proxy prefix cannot pass silently. */
  const intercepted: string[] = [];
  let chrome: { child: unknown; profile: string; executable: string };
  let cdp!: ReturnType<typeof makeCdp>;
  let baseUrl: string;

  before(async () => {
    // The fixture mounts a dead *video* slide; the client kill switch (default off)
    // would degrade it to a still before any <video> mounts. Enable it for this server.
    process.env.VITE_VIDEOS_ENABLED = 'true';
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
    await cdp.send('Fetch.enable', { patterns: PROXY_PATTERNS });
    cdp.on('Fetch.requestPaused', async (params: { requestId: string; request?: { url?: string } }) => {
      if (params.request?.url) intercepted.push(params.request.url);
      // Stalling answers nothing: the request stays pending, no `error` event ever fires, and
      // only the component's watchdog can end the wait. That is what production looks like.
      if (interceptMode === 'stall') {
        stalledCount++;
        return;
      }
      try {
        await cdp.send('Fetch.failRequest', {
          requestId: params.requestId,
          errorReason: 'AddressUnreachable',
        });
      } catch {
        /* the request may already have been handled */
      }
    });
    await cdp.send('Page.navigate', { url: `${baseUrl}?run=fail` });
    await waitForPage(
      cdp,
      'window.__e03s01Run === "fail" && window.__e03s01Ready === true',
      45_000,
      'the render fixture to mount',
    );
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
   * Re-sample the live page until it is in the state under test, or the budget runs out.
   *
   * "In the state under test" is `ready` — by default, every media element the browser
   * attempted has failed and a plate has painted over the box it vacated. Cards animate
   * their entrance, so a sample taken the instant the failure lands can catch the plate
   * mid-layout; retrying until it paints is what makes this deterministic rather than a
   * race. A plate that never paints is the failure this story is about, so the loop exits
   * on the budget and the assertions report the last sample rather than a generic timeout.
   *
   * This polls the same mounted page; it does not reload. Each test that wants a different
   * media outcome navigates deliberately (see the hang test) rather than relying on here.
   *
   * `patienceMs` suppresses the early bail-out. The shortcut exists because a plate that is
   * never coming shows up as an unchanging sample after a few polls, and burning 25s per card
   * to discover that is waste. It is wrong for the hang path, where the page is *supposed* to
   * look frozen until the component's own timer fires seconds later.
   */
  async function sample(
    ready: (samples: Sample[]) => boolean = defaultReady,
    patienceMs = 0,
  ): Promise<Sample[]> {
    const until = Date.now() + (patienceMs > BUDGET_MS ? patienceMs * 2 : BUDGET_MS);
    const noShortcutBefore = Date.now() + patienceMs;
    let last: Sample[] = [];
    let prevSig = '';
    let stalls = 0;
    while (Date.now() < until) {
      last = (await evaluate(cdp, SAMPLE_EXPRESSION)) as Sample[];
      if (ready(last)) return last;
      // Stable-but-broken means the plate is never coming: stop waiting and let the
      // assertions name the blank card, instead of burning 25s once per card.
      // Stability only counts as "the plate is never coming" once patience has run out;
      // counting it during the grace window would bail the moment the window closed, on a
      // sample that was frozen precisely because a timer had not fired yet.
      const sig = JSON.stringify(last);
      const patient = Date.now() < noShortcutBefore;
      stalls = sig === prevSig && !patient ? stalls + 1 : 0;
      prevSig = sig;
      if (cardsAreMounted(last) && stalls >= STALL_POLLS) return last;
      await new Promise((r) => setTimeout(r, 250));
    }
    // The budget is gone. Return the last sample so the assertions below report
    // which card stayed blank, rather than a generic timeout.
    if (process.env.E03_DEBUG) console.error('[e03s01] unfinished sample', JSON.stringify(last, null, 1));
    return last;
  }

  function defaultReady(samples: Sample[]): boolean {
    return mediaAttemptsHaveFailed(samples) && platesArePainted(samples);
  }

  test('media fails for the mounted slides, at the browser level', { timeout: testTimeout(BUDGET_MS) }, async () => {
    const samples = await sample();
    // Without this the suite would still pass if the proxy prefix changed and Vite began
    // answering these URLs with a 404: the DOM would report an error either way, and the
    // claim "failed at the browser level" would be testing something else.
    assert.ok(
      intercepted.length > 0,
      'the browser intercepted no media request — the stub matched nothing, so every failure ' +
        'below came from somewhere other than Fetch interception (check urlPattern against ' +
        'getProxiedImageUrl)',
    );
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
      // The DOM reported these as broken; prove *we* broke them. If getProxiedImageUrl ever
      // changes prefix, Vite would 404 the URL, the card would fall back, and every assertion
      // above would still hold — green while testing a server error instead of a network one.
      for (const m of s.failedMedia) {
        assert.ok(
          intercepted.some((u) => u.startsWith(m.src)),
          `${s.name}: ${m.src} failed without being intercepted — some other layer is failing ` +
            'this media, so the browser-level stub is no longer what the suite is testing',
        );
      }
    }
  });

  // One named test per shipped card type, enumerated from the filesystem rather than
  // from a list maintained here: a card added to src/components/cards arrives in this
  // suite's test list under its own name, and cannot be quietly uncovered.
  /** The one record for `name`, or a failure that says the fixture dropped the card. */
  async function sampleCard(name: string, ready?: (samples: Sample[]) => boolean): Promise<Sample> {
    const found = (await sample(ready)).find((x) => x.name === name);
    assert.ok(
      found,
      `${name} was not sampled — the fixture does not mount it, so the card has no render ` +
        'contract. Mount it in tests/fixtures/mediaRenderContract.entry.tsx.',
    );
    return found as Sample;
  }

  for (const name of shippedCardComponents()) {
    test(`${name}: paints a gradient plate, never a void`, { timeout: testTimeout(BUDGET_MS) }, async () => {
      const s = await sampleCard(name);

      assert.deepEqual(
        s.unresolvedGradients,
        [],
        `${s.name}: gradients painted with unresolved var() stops — the class is real, the paint is not`,
      );

      if (s.liveMedia.length === 0 && s.failedMedia.length === 0) {
        // Nothing to vacate on this slide, so the slide itself is what must not be blank:
        // a gradient plate over at least half of it, or an opaque background fill.
        assert.ok(
          s.slidePlates.length > 0 || isOpaqueColor(s.backgroundColor),
          `${s.name}: a slide with no media painted neither a plate over at least half of the ` +
            `${s.cardBox.w}x${s.cardBox.h} slide (best gradient coverage ${s.bestPlateCoverage}) ` +
            `nor an opaque background (computed ${s.backgroundColor}). This is the blank plate ` +
            'the epic forbids.',
        );
      }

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

  test('the failed video slide gives up on the clip and still paints', { timeout: testTimeout(BUDGET_MS) }, async () => {
    const twist = await sampleCard('StatementTwistCard');
    assert.ok(
      twist.failedMedia.some((m) => m.tag === 'VIDEO'),
      'StatementTwistCard mounts a video and nothing reported a video failure, so the clip ' +
        'fallback ladder was never exercised',
    );
    // The ladder for a dead clip with a dead thumbnail ends on the poster plate, not on the
    // "Media unavailable" notice: the notice belongs to the card that hands the slide back
    // to the parent, which the fixture deliberately does not simulate. `terminal` is still
    // sampled, so if that rung ever becomes reachable here the assertion below can be
    // tightened to demand it instead of merely reporting it.
    if (process.env.E03_DEBUG) {
      console.error(`[e03s01] StatementTwistCard terminal=${twist.terminal} pending=${twist.pending}`);
    }
    assert.ok(
      twist.failedMedia.every((m) => m.plate !== null),
      `StatementTwistCard failed its media and left ${
        twist.failedMedia.filter((m) => !m.plate).length
      } element(s) with no plate over the box they vacated (background ${twist.backgroundColor})`,
    );
  });

  /**
   * Media that hangs instead of failing — the common production case, and the one every
   * other test in this file avoids.
   *
   * RiffleMediaViewer hands a poster 8s and a video 10s before deciding for itself
   * (`setTimeout(handlePosterError, 8_000)` and friends). Failing requests at the network
   * layer never reaches those timers: the browser reports the error first, so the plate
   * arrives for a reason the component did not choose. A change that deleted the poster
   * watchdog would therefore keep this suite green while a slow CDN left the reader with a
   * spinner over a dark slide indefinitely. Here the same URLs are neither answered nor
   * failed, so the only route to a painted plate is the component giving up on the artwork.
   */
  test('media that hangs forever is abandoned and still paints a plate', {
    // The whole ladder runs here: clip grace, clip retry on the unproxied URL, then the
    // poster's own grace window after image mode mounts. Sized from the component's timers.
    timeout: testTimeout(WATCHDOG_MS * 2),
  }, async () => {
    interceptMode = 'stall';
    intercepted.length = 0;
    try {
      await cdp.send('Page.navigate', { url: `${baseUrl}?run=hang` });
      // The token, not `__e03s01Ready`: Page.navigate resolves when navigation *starts*, and
      // the outgoing fail-mode document still reports itself ready, so a flag-only wait can
      // hand the first samples back from the previous document.
      await waitForPage(
        cdp,
        'window.__e03s01Run === "hang" && window.__e03s01Ready === true',
        45_000,
        'the hung fixture to remount',
      );
      // `platesArePainted` rather than the default predicate: under a stall no `error` event
      // ever fires, so waiting for failed media would wait for something that cannot happen.
      const hung = await sample(platesArePainted, WATCHDOG_MS);
      const stalledUrls = [...new Set(intercepted)];
      assert.ok(
        stalledUrls.length >= 2,
        `stalled only ${stalledUrls.length} request(s) — media was never attempted through the ` +
          `intercepted path (${stalledUrls.join(', ') || 'none'}), so this test proved nothing`,
      );
      assert.ok(stalledCount > 0, 'stall mode answered every request — nothing hung');
      for (const s of hung) {
        assert.equal(
          s.failedMedia.length,
          0,
          `${s.name}: ${s.failedMedia.length} media error(s) during a stall — the stub answered ` +
            'the request, so this is not the hang path',
        );
        assert.equal(
          s.loadedMedia.length,
          0,
          `${s.name}: ${s.loadedMedia.length} media element(s) reported success during a stall — ` +
            'nothing was ever served, so a load event here is a lie from the cache or the stub',
        );
        if (s.liveMedia.length === 0) continue; // a media-less slide is judged by its own test
        assert.equal(
          s.pending,
          false,
          `${s.name}: media hung and the slide is still showing its loading affordance — the ` +
            'wait never ended',
        );
        for (const m of s.liveMedia) {
          assert.ok(
            m.slotPlate >= 0.9 || s.terminal,
            `${s.name}: a hung ${m.tag} was abandoned over a slot with plate coverage ` +
              `${m.slotPlate} and no terminal notice (slide background ${s.backgroundColor}). ` +
              'The reader is left looking at the void the epic forbids.',
          );
        }
      }
    } finally {
      // Leave interception in the state the rest of the suite expects. Disabling and
      // re-arming also releases every request this run left paused, so a later test can
      // not inherit them.
      interceptMode = 'fail';
      stalledCount = 0;
      intercepted.length = 0;
      await cdp.send('Fetch.disable');
      await cdp.send('Fetch.enable', { patterns: PROXY_PATTERNS });
    }
  });
});
