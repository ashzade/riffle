/**
 * story: e03s02 — readiness must mean "committed", measured at the instant it is published.
 *
 * The fixture published `window.__e03s02Ready = true` as a module top-level statement, right after
 * calling `root.render()`. `createRoot().render()` only *schedules* a concurrent render, so the flag
 * could flip while the licensing buttons existed nowhere in the document and React had attached no
 * listeners. The driver polls that flag and then dispatches `info.click()`.
 *
 * Whether that gap is actually hit depends on how the page's tasks interleave with the CDP round
 * trip, which is why it showed up only on CI (runs 46446914852, 46452231557) and not on a warm
 * laptop, and why slowing the CPU does not reproduce it: throttling delays both sides together.
 *
 * So this observes the moment of publication directly. `Page.addScriptToEvaluateOnNewDocument`
 * installs an accessor before any page script runs, records how many runs were in the DOM when the
 * flag was written, and the assertion reads that record. Reverting the fixture to a module-scope
 * assignment makes the recorded count 0 and fails this deterministically.
 */
// story: e03s02
import assert from 'node:assert/strict';
import net from 'node:net';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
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

import { CI_CLOCKS, RUN_COUNT, describeBudgetMs } from './fixtures/attributionTimings.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURE_URL_PATH = '/tests/fixtures/attribution-contract.html';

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

/**
 * Intercepts the write to `__e03s02Ready` and snapshots the committed tree at that instant.
 *
 * A plain read after the fact cannot show the race — by the time the driver asks, React may already
 * have committed. The accessor runs *during* the assignment.
 */
const READY_PROBE = `
  window.__e03s02ReadyAtWrite = null;
  (() => {
    let value = undefined;
    Object.defineProperty(window, '__e03s02Ready', {
      configurable: true,
      get() { return value; },
      set(next) {
        value = next;
        if (next === true && window.__e03s02ReadyAtWrite === null) {
          window.__e03s02ReadyAtWrite = {
            runs: document.querySelectorAll('[data-attribution-run]').length,
            triggers: document.querySelectorAll('button[aria-label="Licensing details"]').length,
          };
        }
      },
    });
  })();
`;

describe(
  'attribution readiness is published after commit',
  { timeout: describeBudgetMs(CI_CLOCKS, 1) },
  () => {
    const browser = findChrome();
    if (!browser) {
      test.skip('no Chromium browser found — readiness ordering is only observable in a real browser');
      return;
    }

    let vite: ViteDevServer;
    let chrome: { child: unknown; profile: string; executable: string };
    let cdp!: ReturnType<typeof makeCdp>;
    let baseUrl = '';

    before(async () => {
      vite = await createViteServer({
        root: REPO_ROOT,
        configFile: path.join(REPO_ROOT, 'vite.config.ts'),
        logLevel: 'silent',
        server: { port: await freePort(), host: '127.0.0.1', strictPort: true },
      });
      await vite.listen();
      const viteUrl = vite.resolvedUrls?.local[0];
      assert.ok(viteUrl, 'vite dev server did not report a local URL');
      baseUrl = viteUrl;

      const cdpPort = await freePort();
      chrome = launchHeadlessChrome(cdpPort);
      cdp = makeCdp(await openPageTarget(cdpPort));
      await cdp.ready;
      await cdp.send('Page.enable');
      await cdp.send('Runtime.enable');
      // Installed before any page script runs, so the accessor is in place when the module assigns.
      await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: READY_PROBE });
    });

    after(async () => {
      cdp?.close();
      if (chrome) killChrome(chrome as Parameters<typeof killChrome>[0]);
      await vite?.close();
    });

    test('the tree is committed and clickable at the moment readiness is published', async () => {
      await cdp.send('Page.navigate', { url: `${baseUrl}${FIXTURE_URL_PATH}` });
      await waitForPage(cdp, 'window.__e03s02Ready === true', CI_CLOCKS.mountMs, 'fixture mount');

      const atWrite = await evaluate(
        cdp,
        `JSON.stringify(window.__e03s02ReadyAtWrite ?? null)`,
      );
      assert.ok(atWrite, '__e03s02Ready was published without the probe seeing the write');
      const { runs, triggers } = JSON.parse(atWrite as string) as { runs: number; triggers: number };

      assert.equal(
        runs,
        RUN_COUNT,
        `readiness was published with ${runs} of ${RUN_COUNT} runs committed to the DOM — a driver that ` +
          'clicks on seeing the flag can hit a node that does not exist yet',
      );
      assert.equal(
        triggers,
        RUN_COUNT,
        `readiness was published with ${triggers} of ${RUN_COUNT} licensing buttons committed — the open ` +
          'pass can dispatch a click React never receives, which is the lost first click',
      );
    });
  },
);
