// story: e06s02
//
// The hit-area check must be able to go red for the stated reason. That is e06's exit criterion 4, and it is
// the criterion a grep would silently satisfy: a test that looks for `w-1.5 h-1.5` in a stylesheet goes green
// the day someone writes `w-[6px]`, because it is asserting the absence of a string rather than the presence
// of a target. These tests grade measured pixels in a real browser instead.
//
// Three mutations, each chosen so the *only* thing that changed is the thing the check is for:
//   1. A painted circle shrinks while the markup keeps its `after:-inset-1`. The padding is still declared;
//      the target is not there. Red, and red because the box is small.
//   2. The `after:` padding is removed outright. Red, and red because the walk found nothing past the box.
//   3. Neither mutation — the control is padded and full-size. Green, which is what makes 1 and 2 evidence
//      rather than a check that fails everything.
//
// The browser-backed cases declare that dependency: they skip with a reason locally and fail under CI, where
// a skip would be a quiet hole in the gate (same rule as tests/a11yGate.test.ts:22-38).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

import * as mod from '../scripts/lib/headless-browser.mjs';

const REPO = path.resolve('.');
const isCi = (): boolean => process.env.GITHUB_ACTIONS === 'true';
const requireBrowser = (t: { skip(m?: string): void }, why: string): boolean => {
  if (mod.findChrome() !== null) return true;
  assert.ok(!isCi(), `${why} — CI installs a browser, so skipping there would hide the control`);
  t.skip('no Chromium browser found (set IMPECCABLE_BROWSER to run this locally)');
  return false;
};

const read = (file: string): string =>
  fs.readFileSync(path.join(REPO, 'tests', 'fixtures', file), 'utf-8');

// The probe is the same page program the gate installs — read from scripts/lib, not reimplemented here — so
// these tests fail when the shipped instrument goes blind rather than when a copy of its logic drifts.
const PROBE = fs.readFileSync(path.join(REPO, 'scripts', 'lib', 'a11y-hit-targets-page.js'), 'utf-8');

let port = 9600;
async function measureFixture(file: string): Promise<any> {
  const html = read(file);
  const srv = http.createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(html);
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r as () => void));
  const url = `http://127.0.0.1:${(srv.address() as any).port}/`;
  const cdpPort = ++port;
  const launched = mod.launchHeadlessChrome(cdpPort, { width: 390, height: 844 });
  const cdp = mod.makeCdp(await mod.openPageTarget(cdpPort));
  await cdp.ready;
  try {
    await cdp.send('Page.enable');
    await cdp.send('Page.navigate', { url });
    await mod.waitForPage(cdp, 'document.readyState === "complete"', 15000, 'fixture');
    if ((await mod.evaluate(cdp, PROBE)) !== true) throw new Error('the probe did not install');
    const raw = await mod.evaluate(cdp,
      'JSON.stringify({ report: window.__A11Y_HIT_TARGETS__.measure() })', 30000);
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : null;
    if (!parsed || !parsed.report) throw new Error(`probe returned no report: ${raw}`);
    return parsed.report;
  } finally {
    try { cdp.close(); } catch { /* gone */ }
    mod.killChrome(launched);
    srv.close();
  }
}

const byLabel = (report: any, needle: string) =>
  report.rows.find((r: any) => String(r.label).includes(needle));

test('the probe measures the box a press lands in, not the box CSS drew', async (t) => {
  if (!requireBrowser(t, 'hit-area probe')) return;
  const report = await measureFixture('a11yHitTargets.afterPadding.html');
  const padded = byLabel(report, 'Padded circle');
  const bare = byLabel(report, 'Bare circle');

  // The premise the whole story rests on: axe reads the border box and calls a 36px control sufficient, while
  // the reader's press reaches further. The probe has to see further than axe, or it is not an instrument.
  assert.ok(padded.box.w === 36, 'visible box is the border box, unchanged');
  assert.ok(padded.hit.w > padded.box.w, `padded control must measure beyond its box, got ${padded.hit.w}`);
  assert.ok(bare.hit.w === bare.box.w, 'a control with no padding must not gain reach from nowhere');

  // And the padding is not free: a 1px border eats 1px per side, which is how a "44x44" claim became 42.
  // The reported number is what a press gets, so it must be the smaller, true one.
  assert.ok(padded.hit.w < 44, `a 36px box with -inset-1 and a 1px border reaches 42, not 44 (got ${padded.hit.w})`);
  assert.ok(padded.belowFloor === true, 'and the house floor therefore goes red on it');
});

test('shrinking the paint under an unchanged after:-inset-1 turns the check red', async (t) => {
  if (!requireBrowser(t, 'hit-area mutation')) return;
  // Same class string as the passing fixture, smaller circle. Anything that grades the markup — a grep for
  // `w-9 h-9`, a review that reads `after:-inset-1` and moves on — sees no difference here. The box does.
  const report = await measureFixture('a11yHitTargets.shrunkPaint.html');
  const control = byLabel(report, 'Padded circle');
  assert.ok(control, 'the control is still in the population');
  assert.ok(control.box.w <= 20, `the mutation shrank the visible box, got ${control.box.w}`);
  assert.ok(control.hit.h < 44, `the hit box fell with the paint: ${control.hit.h}px`);
  assert.ok(control.belowFloor, 'and the check is red for that reason');
  assert.match(control.floorWhy, /44px/, 'naming the floor the finding is against');
});

test('removing the after: padding is red because the walk found nothing, not because a string vanished', async (t) => {
  if (!requireBrowser(t, 'hit-area no-padding')) return;
  const report = await measureFixture('a11yHitTargets.noPadding.html');
  const control = byLabel(report, 'Unpadded circle');
  const e = control.expansion;
  assert.deepEqual([e.left, e.right, e.top, e.bottom], [0, 0, 0, 0],
    'with no padding there is nothing past the border box to find');
  assert.ok(control.belowFloor, 'red, and the reason is the measured box');
});

test('a control the reader cannot see is reported as unmeasurable, never as a pass', async (t) => {
  if (!requireBrowser(t, 'hit-area off-screen')) return;
  const report = await measureFixture('a11yHitTargets.offscreen.html');
  const gone = report.rows.find((r: any) => r.status === 'off-viewport');
  assert.ok(gone, 'a control below the audited fold is named and separated from the graded population');
  assert.equal(gone.hit, null, 'it carries no hit box, so nothing can claim it passed');
  // The distinction the gate depends on: a run that measured nothing prints 0 controls, not a clean sheet.
  assert.equal(report.summary.measured, report.rows.length - report.rows.filter((r: any) => r.status !== 'measured').length);
});

test('the probe decides floors from semantics, never from a class name', () => {
  // Guard on the one reasoning error this story was written to remove. If someone reintroduces a
  // className test, the fixture-based mutation above still passes, so the pin has to be here.
  const source = fs.readFileSync(path.join(REPO, 'scripts', 'lib', 'a11y-hit-targets-page.js'), 'utf-8');
  assert.ok(!/className/.test(source), 'the probe must not read className to decide a floor');
  assert.ok(/elementFromPoint/.test(source), 'and must decide by hit-testing');
});
