// story: fix-ci-a11y-harness — BUG-2026-12-08T19-56-16Z cause B.
//
// The oracle graded from whichever painted pixel looked most like ink, which silently assumed the
// rasterizer produces fully-covered 11px glyph pixels. The GitHub runner's does not: its best pixel is an
// ~82%-coverage edge (#333b32 where #10231a was declared), so the same fixture measured 8.89:1 on CI and
// 12.68:1 on macOS — six days of red CI on numbers that described the rasterizer, not the page.
//
// The contract these tests pin: the ink side of the ratio comes from what the CSS *declares* (resolved by
// the browser itself, alpha included), and the painted pixels supply only the ground — the one thing no
// colour model can guess. A shot pair with no pure-ink pixel at all must grade to the declared ink's ratio.
//
// The synthetic shot pairs are built in-page on a canvas and fed to the real grade(): no fixture depends on
// how any machine rasterizes an 11px glyph, which is exactly the property under test.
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
import { requireBrowserFor } from './browserGate.ts';

const REPO = path.resolve('.');
const ORACLE_SRC = fs.readFileSync(path.join(REPO, 'scripts', 'lib', 'a11y-contrast-page.js'), 'utf-8');

// The same colour math the oracle performs, so the expected numbers are derived, not magic.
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
const blend = (ink: number[], ground: number[], alpha: number): number[] =>
  ink.map((v, k) => alpha * v + (1 - alpha) * ground[k]);

const GROUND = rgb('#cfe8d5'); // the darker stop of both gradient fixtures, painted flat in the shots
const INK = rgb('#10231a'); // gradientHighContrast's declared opaque ink
const MOSS = rgb('#5b6b61'); // the moss both alpha fixtures declare

describe('the contrast oracle is renderer-independent', () => {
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

  // Installs the oracle on a freshly-navigated fixture and returns the page's own grade() verdict for a
  // shot pair built on the fly: `fill` paints the node's box in the ink shot, `null` leaves it bare.
  const gradeSynthetic = async (
    fixture: string,
    fill: string | null,
    ground = '#cfe8d5',
  ): Promise<{ ratio?: number; ink?: string; ground?: string; reason?: string }> => {
    await cdp!.send('Page.navigate', { url: `${baseUrl}/${fixture}` });
    await waitForPage(cdp!, `document.querySelector('p') !== null`, 15_000, fixture);
    await evaluate(cdp!, ORACLE_SRC, 30_000);
    return evaluate(
      cdp!,
      `(async () => {
        const oracle = window.__A11Y_ORACLE__;
        const rect = oracle.show('p');
        if (!rect) return { reason: 'show() found no rect' };
        const dpr = window.devicePixelRatio || 1;
        const W = Math.round(document.documentElement.clientWidth * dpr);
        const H = Math.round(window.innerHeight * dpr);
        const shot = (fillColor) => {
          const c = document.createElement('canvas');
          c.width = W; c.height = H;
          const x = c.getContext('2d');
          x.fillStyle = '${ground}';
          x.fillRect(0, 0, W, H);
          if (fillColor) {
            x.fillStyle = fillColor;
            x.fillRect(Math.floor(rect.x * dpr), Math.floor(rect.y * dpr),
                       Math.ceil(rect.w * dpr), Math.ceil(rect.h * dpr));
          }
          return c.toDataURL('image/png').slice('data:image/png;base64,'.length);
        };
        return oracle.grade({ ink: shot(${fill ? JSON.stringify(fill) : 'null'}), ground: shot(null), rect, target: 'p' });
      })()`,
      30_000,
    );
  };

  test('opaque ink with no fully-covered pixel still grades to the declared ratio', async (t) => {
    if (!requireBrowserFor(t, 'the coverage tests need a Chromium build')) return;
    // #333b31 is the exact pixel the GitHub runner measured for this fixture — an ~82%-coverage edge,
    // 35/channel from the declared #10231a, and the only kind of pixel the runner's rasterizer produced.
    const res = await gradeSynthetic('a11yGate.gradientHighContrast.html', '#333b31');
    assert.ok(res.ratio, `grade() must return a ratio, not a refusal: ${JSON.stringify(res)}`);
    const expected = contrast(INK, GROUND);
    assert.ok(
      Math.abs(res.ratio! - expected) <= 0.2,
      `the ratio must be the declared ink's ${expected.toFixed(2)}:1 regardless of glyph coverage, got ${res.ratio}`,
    );
    assert.equal(res.ink, '#10231a', 'the reported ink is what the CSS declares, not the fringe pixel');
  });

  test('alpha ink at partial coverage grades the declared blend, not the edge pixel', async (t) => {
    if (!requireBrowserFor(t, 'the coverage tests need a Chromium build')) return;
    // 80% coverage of the 70%-alpha blend over the fixture's ground: (142,162,148) sits 55/channel from the
    // raw declared colour, so a grader that windows around the raw colour rejects it — the exact refusal
    // mode the INK_COMMIT_MAX comment warns about on darker grounds.
    const painted = blend(blend(MOSS, GROUND, 0.7), GROUND, 0.8);
    const fill = '#' + painted.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');
    const res = await gradeSynthetic('a11yGate.gradientLowContrast.html', fill);
    assert.ok(res.ratio, `grade() must return a ratio, not a refusal: ${JSON.stringify(res)}`);
    const expected = contrast(blend(MOSS, GROUND, 0.7), GROUND);
    assert.ok(
      Math.abs(res.ratio! - expected) <= 0.15,
      `the ratio must be the declared 70% blend's ${expected.toFixed(2)}:1, got ${res.ratio}`,
    );
  });

  test('an oklab ink the colour regex cannot parse still grades from the resolved paint', async (t) => {
    if (!requireBrowserFor(t, 'the coverage tests need a Chromium build')) return;
    // The flagship surface: color: oklab(… / 0.7), a computed string parseColor() returns null for. The
    // browser resolves it natively; grading must not fall back to whichever pixel happened to be furthest.
    const res = await gradeSynthetic('a11yGate.flagshipOklab.html', '#8c9790', '#ffffff');
    assert.ok(res.ratio, `grade() must return a ratio, not a refusal: ${JSON.stringify(res)}`);
    const expected = contrast(blend(MOSS, [255, 255, 255], 0.7), [255, 255, 255]);
    assert.ok(
      Math.abs(res.ratio! - 3.02) <= 0.06 && Math.abs(res.ratio! - expected) <= 0.06,
      `the flagship hint must hold its 3.02:1, got ${res.ratio}`,
    );
  });
});
