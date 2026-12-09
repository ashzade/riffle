// story: BUG-2026-12-09T01-30-00Z cause C — hide()'s own mutation can start a CSS transition.
//
// The oracle pairs the declared ink with the ground shot taken after hide() removes it. hide() sets
// `color: transparent` — and on an element that declares `transition-colors` (the live "Key Takeaways"
// anchor does) that mutation fades over 150 ms instead of committing. A ground shot landing mid-fade
// shows the glyph half-gone; grade() pairs the declared ink with the fade's own ghost — #cdd2cf decodes
// exactly as #5b6b61 at ~30% over white — and reports a phantom 3.69:1 violation of a hint that clears
// AA at 5.64:1. An idle machine finished the fade before the shot and passed the same tree: the verdict
// was the capture clock, not the page.
//
// The contract these tests pin: hide() commits on the timeline. After it returns, the element's next
// painted frame shows the ink gone — never half-gone — so a compliant hint measures its true ratio on
// every runner, and the run's verdict describes the page instead of the scheduler.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { after, before, describe } from 'node:test';

import {
  evaluate,
  killChrome,
  launchHeadlessChrome,
  makeCdp,
  openPageTarget,
  waitForPage,
} from '../scripts/lib/headless-browser.mjs';
import { measureTarget } from '../scripts/lib/a11y-contrast.mjs';
import { requireBrowserFor } from './browserGate.ts';

const REPO = path.resolve('.');
const ORACLE_SRC = fs.readFileSync(path.join(REPO, 'scripts', 'lib', 'a11y-contrast-page.js'), 'utf-8');

// The same colour math the oracle performs, so the expected number is derived, not magic.
const srgb = (v: number): number => {
  const x = v / 255;
  return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
};
const lum = (c: number[]): number => 0.2126 * srgb(c[0]) + 0.7152 * srgb(c[1]) + 0.0722 * srgb(c[2]);
const contrast = (a: number[], b: number[]): number => {
  const [la, lb] = [lum(a), lum(b)];
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
};
const rgb = (h: string): number[] => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));

const INK = rgb('#5b6b61'); // the anchor's declared colour — the live "Key Takeaways" ink
const CARD = rgb('#ffffff'); // the white summary card the live anchor sits on

describe('the oracle commits hide() on the timeline', () => {
  let chrome: ReturnType<typeof launchHeadlessChrome> | null = null;
  let cdp: ReturnType<typeof makeCdp> | null = null;
  let server: http.Server | null = null;
  let baseUrl = '';

  before(async () => {
    server = http.createServer((req, res) => {
      const file = String(req.url ?? '/').split('?')[0].replace(/^\//, '') || 'index.html';
      const abs = path.join(REPO, 'tests', 'fixtures', file);
      if (!fs.existsSync(abs)) {
        res.writeHead(404).end();
        return;
      }
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(fs.readFileSync(abs, 'utf-8'));
    });
    await new Promise<void>((resolve) => (server as http.Server).listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const cdpPort = await new Promise<number>((resolve, reject) => {
      const probe = net.createServer();
      probe.listen(0, '127.0.0.1', () => {
        const { port } = probe.address() as { port: number };
        probe.close(() => resolve(port));
      });
      probe.on('error', reject);
    });
    chrome = launchHeadlessChrome(cdpPort, { width: 1280, height: 800 });
    cdp = makeCdp(await openPageTarget(cdpPort));
    await cdp.ready;
    await cdp.send('Page.enable');
  });

  after(async () => {
    if (chrome) killChrome(chrome as Parameters<typeof killChrome>[0]);
    server?.close();
  });

  test('a hint whose colour transition is running measures its true ratio, not its fading ghost', async (t) => {
    if (!requireBrowserFor(t, 'the hide-commit test needs a Chromium build')) return;
    // The real runner choreography — show, verified ink shot, hide, verified ground shot, restore, grade
    // — driven through the same measureTarget() the audit runs for its named surfaces. The fixture's
    // transition is stretched to 3 s so the mid-fade window is deterministic: without the commit, the
    // ground shot always lands inside it and grades the ghost; with it, hide() finishes the transition
    // and the shot shows the card.
    await cdp!.send('Page.navigate', { url: `${baseUrl}/a11yGate.fadingHint.html` });
    await waitForPage(cdp!, `document.querySelector('#fading-hint') !== null`, 15_000, 'fadingHint');
    await evaluate(cdp!, ORACLE_SRC, 30_000);

    const res = await measureTarget({ evaluate }, cdp!, '#fading-hint');
    assert.ok(res.ratio, `the runner must measure the hint, not refuse it: ${JSON.stringify(res)}`);
    const expected = contrast(INK, CARD);
    assert.ok(
      Math.abs(res.ratio! - expected) <= 0.15,
      `a hint declaring #5b6b61 on white must measure its ${expected.toFixed(2)}:1 — a ground shot ` +
        `landing inside hide()'s own transition grades the ink's fading ghost instead (${JSON.stringify(res)})`,
    );
    assert.equal(res.ground, '#ffffff', 'the ground is the card white, not the glyph mid-fade');
  });
});