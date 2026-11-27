/**
 * story: e03s03 — the report affordance says what a tap actually does.
 *
 * Reporting is fully wired: `POST /api/report` writes the permanent global reported-media
 * blocklist and `stripReportedMediaFromPool()` takes the asset out of the live pool for every
 * reader (`tests/mediaReporting.test.ts:146` already proves that half). What this suite pins is
 * the other half — what the control tells the reader before they tap it:
 *
 *   1. The Licensing Details sheet promised "it will be hidden from your feed" — a personal,
 *      device-local effect. The action is global and permanent.
 *   2. The "Media Unavailable" panel promised "the source will be replaced" instead, and labelled
 *      the tap "Report this media as broken", a reason the reader never gave; reason capture is
 *      an explicit non-goal in `docs/media-reporting.md` §2.
 *   3. Only the sheet button carried an `aria-label`, so one of the two paths into a global
 *      blocklist write had no accessible name at all.
 *
 * Like the e03s01/e03s02 contracts this is sampled from a real Chromium through the DevTools
 * protocol (`tests/fixtures/reportContract.entry.tsx` mounts the viewer): the assertions are the
 * strings a reader can act on, read out of the rendered DOM. No browser: skip locally with a
 * reason, fail under GITHUB_ACTIONS.
 */
import assert from 'node:assert/strict';
import net from 'node:net';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createServer as createViteServer, type ViteDevServer } from 'vite';

import * as mediaViewer from '../src/components/media/RiffleMediaViewer';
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
const FIXTURE_URL_PATH = '/tests/fixtures/report-contract.html';

type Affordance = { present: boolean; label: string; title: string; ariaLabel: string };
type Reading = Record<'sheet' | 'panel', Affordance>;

const isCi = (): boolean => process.env.GITHUB_ACTIONS === 'true';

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

describe('report affordance contract (e03s03)', { timeout: 45_000 + 4 * 30_000 }, () => {
  const browser = findChrome();
  if (!browser) {
    const message =
      'no Chromium browser found — this contract reads the rendered report affordances from a ' +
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
    // Dead media is failed at the network layer, offline and deterministic. /api/* is
    // intercepted too so the tap cannot reach a proxy that is not running in this suite.
    await cdp.send('Fetch.enable', {
      patterns: [
        { urlPattern: '*/api/*', requestStage: 'Request' },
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

    await cdp.send('Page.navigate', { url: `${viteUrl.replace(/\/$/, '')}${FIXTURE_URL_PATH}` });
    await waitForPage(cdp, 'window.__e03s03Ready === true', 45_000, 'the report fixture to mount');
    const ready = await evaluate(cdp, 'window.__e03s03Setup()');
    assert.equal(ready, true, 'both report affordances should be reachable on this rung');
  });

  after(async () => {
    if (cdp) cdp.close();
    if (chrome) killChrome(chrome as Parameters<typeof killChrome>[0]);
    await vite?.close();
  });

  async function read(): Promise<Reading> {
    return (await evaluate(cdp, 'window.__e03s03Read()')) as Reading;
  }

  // Runs first: every later test either reads the pre-tap copy or states the state it needs.
  test('both affordances render the copy from one exported constant, not two hand-typed strings', async () => {
    const { reportDisclosure, reportConfirmation } = mediaViewer;
    assert.match(reportDisclosure, /every reader/i);
    assert.doesNotMatch(reportDisclosure, /broken|irrelevant|your feed/i);
    assert.match(reportConfirmation, /every reader/i);
    const seen = await read();
    // The exported constant is the single source of the rendered description; comparing the
    // DOM to it (rather than to a re-typed literal) is what keeps this test honest through a
    // rename of either the constant or the copy.
    assert.equal(seen.sheet.title, reportDisclosure, 'sheet: rendered copy must equal the exported constant');
    assert.equal(seen.panel.title, reportDisclosure, 'panel: rendered copy must equal the exported constant');
  });

  test('both report affordances are present and named', async () => {
    const seen = await read();
    assert.ok(seen.sheet.present, 'the Licensing Details sheet must expose a Report control');
    assert.ok(seen.panel.present, 'the Media Unavailable panel must expose a Report control');
    // Before e03s03 the panel button had no accessible name at all.
    assert.ok(seen.sheet.ariaLabel.length > 0, 'the sheet control needs an accessible name');
    assert.ok(seen.panel.ariaLabel.length > 0, 'the panel control needs an accessible name');
    assert.equal(
      seen.panel.ariaLabel,
      seen.sheet.ariaLabel,
      'one action, one accessible name — a screen-reader user must not hear two different controls',
    );
  });

  test('the disclosure names the global scope instead of a device-local hide', async () => {
    const seen = await read();
    for (const affordance of ['sheet', 'panel'] as const) {
      assert.match(
        seen[affordance].title,
        /every reader|everyone|all readers/i,
        `${affordance}: a report hides the asset for every reader; the copy must not imply it is only this browser`,
      );
      assert.doesNotMatch(
        seen[affordance].title,
        /your feed|only you|this device/i,
        `${affordance}: "hidden from your feed" understates a permanent global blocklist write`,
      );
    }
  });

  test('the two affordances promise the identical consequence', async () => {
    const seen = await read();
    assert.equal(
      seen.panel.title,
      seen.sheet.title,
      'one action reached two ways must not carry two different promises',
    );
    assert.ok(seen.sheet.title.length > 0, 'the disclosure must actually be rendered as a description');
  });

  test('no affordance claims a reason the reader did not give', async () => {
    const seen = await read();
    for (const affordance of ['sheet', 'panel'] as const) {
      const copy = `${seen[affordance].label} ${seen[affordance].title}`;
      // The documented non-goal is *any* invented reason, not only the three words that used to
      // be on the button (docs/media-reporting.md §2). A closed three-word list let a reworded
      // constant — "it is flagged as spam for every reader" — pass this whole suite, so the ban
      // covers the reason vocabulary a future copy edit is likely to reach for.
      assert.doesNotMatch(
        copy,
        /\b(broken|irrelevant|inappropriate|spam|offensive|explicit|graphic|unsafe|harmful|wrong|incorrect|misleading|outdated|duplicate|unfit|unsuitable|low[- ]quality|copyright(?:ed|ed?))\b/i,
        `${affordance}: reason capture is a documented non-goal (docs/media-reporting.md §2), so the label may not invent one`,
      );
      // Shape, not a re-typed sentence (the capsule forbids a second copy of the string): the
      // description must open with the accessible name and then state the consequence in the
      // reader's terms. A reason word smuggled in ahead of the consequence fails here too.
      assert.ok(
        seen[affordance].title.startsWith(`${mediaViewer.reportActionLabel} — it is `),
        `${affordance}: the description is the action name followed by one consequence clause`,
      );
    }
  });

  test('one tap reports, with no confirmation step in between', async () => {
    const beforeCount = await evaluate(cdp, 'window.__e03s03ButtonCount()');
    const tapped = await evaluate(cdp, 'window.__e03s03TapReport()');
    assert.equal(tapped, true, 'the panel control must reach the reported state from a single click');

    const seen = await read();
    const afterCount = await evaluate(cdp, 'window.__e03s03ButtonCount()');
    assert.equal(afterCount, beforeCount, 'a confirmation dialog would add a control (docs/media-reporting.md §4.2 forbids one)');
    for (const affordance of ['sheet', 'panel'] as const) {
      assert.match(seen[affordance].label, /^Reported$/, `${affordance}: the visible label stays one word`);
    }
  });

  test('the confirmation restates the same consequence rather than a new one', async () => {
    const seen = await read();
    // This rung only exists because the previous test tapped. Stating that here rather than
    // relying on declaration order: if the tap stops happening, this fails on its own line
    // instead of quietly re-reading the pre-tap copy and passing.
    for (const affordance of ['sheet', 'panel'] as const) {
      assert.match(
        seen[affordance].label,
        /^Reported$/,
        `${affordance}: expected the reported state produced by the previous test`,
      );
      assert.match(
        seen[affordance].title,
        /every reader|everyone|all readers/i,
        `${affordance}: after the tap the copy must still say who this affects`,
      );
      assert.doesNotMatch(
        seen[affordance].title,
        /your feed|will be replaced/i,
        `${affordance}: the post-tap line must not swap in a different promise`,
      );
      assert.equal(
        seen[affordance].title,
        mediaViewer.reportConfirmation,
        `${affordance}: the post-tap description is the other exported constant, not a literal`,
      );
    }
  });
});
