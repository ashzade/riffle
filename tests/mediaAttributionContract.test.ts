/**
 * story: e03s02 — the licence badge describes the asset actually on screen.
 *
 * The badge and the attribution sheet used to answer "what may I do with this image?" from
 * different inputs: on the lead-poster rung (`usingLeadPoster`) the sheet credited the topic
 * lead image while the badge classified the card's own, different, file, and any attribution
 * the three licence patterns did not recognise fell through to an asserted `Public Domain` —
 * the most permissive licence that exists — with "no restrictions" underneath it.
 *
 * Like the e03s01 render contract this is sampled from a real Chromium: the assertions are
 * the text the reader actually sees in the rendered Licensing Details sheet, read through
 * the DevTools protocol (`tests/fixtures/attributionContract.entry.tsx` mounts the viewers),
 * not component flags. No browser: skip locally with a reason, fail under GITHUB_ACTIONS.
 */
import assert from 'node:assert/strict';
import net from 'node:net';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { CI_CLOCKS, FAST_CLOCKS, RUN_COUNT, describeBudgetMs } from './fixtures/attributionTimings.js';
import { fileURLToPath } from 'node:url';

import { createServer as createViteServer, type ViteDevServer } from 'vite';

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
const FIXTURE_URL_PATH = '/tests/fixtures/attribution-contract.html';

/** Mirrors the strings pinned by tests/fixtures/attributionContract.entry.tsx. */
const LEAD_POSTER_ATTRIBUTION = 'CC BY-SA 4.0: Antikythera mechanism, image by E. Person';
const SWAP_TO_ATTRIBUTION = 'CC0 1.0 Universal: the replacement lead image credit';

type Sheet = { badge: string; plain: string; raw: string };

const isCi = (): boolean => process.env.GITHUB_ACTIONS === 'true';

/** The clocks this run will actually use — the same object the fixture reads. */
const CONTRACT_CLOCKS = isCi() ? CI_CLOCKS : FAST_CLOCKS;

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

describe(
  'attribution contract (e03s02)',
  // Derived, not hand-summed: the ceiling is the fixture's own bounded waits plus slack, so widening
  // a clock cannot silently drop the suite below the work it has to contain (see attributionTimings.ts).
  { timeout: describeBudgetMs(CONTRACT_CLOCKS, 4) },
  () => {
    const browser = findChrome();
    if (!browser) {
      const message =
        'no Chromium browser found — the attribution contract reads the rendered sheet from a ' +
        'real browser (set IMPECCABLE_BROWSER=/path/to/chrome to run it here)';
      assert.ok(!isCi(), message);
      test.skip(message);
      return;
    }

    let vite: ViteDevServer;
    let chrome: { child: unknown; profile: string; executable: string };
    let cdp!: ReturnType<typeof makeCdp>;

    before(async () => {
      vite = await createViteServer({
        root: REPO_ROOT,
        configFile: path.join(REPO_ROOT, 'vite.config.ts'),
        logLevel: 'silent',
        server: { port: await freePort(), host: '127.0.0.1' },
      });
      await vite.listen();
      const viteUrl = vite.resolvedUrls?.local[0];
      assert.ok(viteUrl, 'vite dev server did not report a local URL');

      const cdpPort = await freePort();
      chrome = launchHeadlessChrome(cdpPort);
      cdp = makeCdp(await openPageTarget(cdpPort));
      await cdp.ready;
      await cdp.send('Page.enable');
      await cdp.send('Runtime.enable');
      await cdp.send('Network.enable');
      // Dead media is failed at the network layer, offline and deterministic; whether a
      // plate paints afterwards is e03s01's contract, not this one's concern.
      await cdp.send('Fetch.enable', {
        patterns: [
          { urlPattern: '*/api/proxy-*', requestStage: 'Request' },
          { urlPattern: '*media.invalid*', requestStage: 'Request' },
        ],
      });
      cdp.on('Fetch.requestPaused', async (params: { requestId: string }) => {
        try {
          await cdp.send('Fetch.failRequest', { requestId: params.requestId, errorReason: 'AddressUnreachable' });
        } catch {
          /* already handled */
        }
      });

      // `?slow=1` widens the fixture's per-run clocks on CI hardware; the assertions are identical.
      const fixtureUrl = `${viteUrl.replace(/\/$/, '')}${FIXTURE_URL_PATH}${isCi() ? '?slow=1' : ''}`;
      await cdp.send('Page.navigate', { url: fixtureUrl });
      await waitForPage(cdp, 'window.__e03s02Ready === true', CONTRACT_CLOCKS.mountMs, 'the attribution fixture to mount');
      // The open pass polls six runs, so it must carry its own CDP ceiling: the transport default is
      // 30s per request, which cancelled the expression and reported `CDP Runtime.evaluate timed out`
      // while the node suite budget was far larger (BUG-2026-11-28T22-10-00Z).
      const opened = await evaluate(cdp, 'window.__e03s02Open()', CONTRACT_CLOCKS.evaluateCeilingMs);
      const why = await evaluate(cdp, 'JSON.stringify(window.__e03s02OpenFailures ?? [])');
      assert.equal(
        opened,
        RUN_COUNT,
        `every mounted run should have its sheet open, Details expanded, and raw attribution painted; ` +
          `runs that did not get there: ${why}`,
      );
    });

    after(async () => {
      if (cdp) cdp.close();
      if (chrome) killChrome(chrome as Parameters<typeof killChrome>[0]);
      await vite?.close();
    });

    async function readSheets(): Promise<Record<string, Sheet>> {
      return (await evaluate(cdp, 'window.__e03s02Read()')) as Record<string, Sheet>;
    }

    test('the badge credits the asset actually displayed on the lead-poster rung', async () => {
      const sheets = await readSheets();
      const lead = sheets['lead-poster'];
      assert.ok(lead, 'lead-poster run missing from the fixture');
      // The sheet credits the topic lead image...
      assert.equal(lead.raw, LEAD_POSTER_ATTRIBUTION);
      // ...and the badge must be computed from that same string, not the card's own file.
      assert.equal(lead.badge, 'CC BY-SA');
      assert.doesNotMatch(lead.plain, /no restrictions/i);
    });

    test('unrecognised attribution asserts no licence', async () => {
      const sheets = await readSheets();
      const unknown = sheets['unknown'];
      assert.ok(unknown, 'unknown run missing from the fixture');
      assert.notEqual(unknown.badge, 'Public Domain', 'an unseen licence must not be reported as the most permissive one');
      assert.match(unknown.badge, /\S/, 'the unknown state must still put something legible in the badge');
      assert.match(unknown.plain, /not stated/i, 'the plain line must say the terms were not stated');
      assert.doesNotMatch(unknown.plain, /no restrictions|free to use for anything/i);
    });

    test('recognised licences still resolve as before', async () => {
      const sheets = await readSheets();
      assert.equal(sheets['cc0'].badge, 'Public Domain');
      assert.equal(sheets['cc-by-sa'].badge, 'CC BY-SA');
      assert.equal(sheets['cc-by'].badge, 'CC-BY');
    });

    test('a poster-credit swap recomputes the badge', async () => {
      const before = await readSheets();
      const beforeBadge = before['swap'].badge;
      assert.equal(beforeBadge, 'CC BY-SA', 'the swap run starts on the same lead-poster rung');
      assert.equal(before['swap'].raw, LEAD_POSTER_ATTRIBUTION);

      const swapped = await evaluate(
        cdp,
        `window.__e03s02Swap(${JSON.stringify(SWAP_TO_ATTRIBUTION)})`,
      );
      assert.equal(swapped, true);

      const after = await readSheets();
      assert.equal(after['swap'].raw, SWAP_TO_ATTRIBUTION, 'the sheet follows the new credit');
      assert.notEqual(after['swap'].badge, beforeBadge, 'the badge must move with the sheet, not hold its first value');
      assert.equal(after['swap'].badge, 'Public Domain');
    });
  },
);
