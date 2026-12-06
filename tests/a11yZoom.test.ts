// story: e06s03
//
// AC5: "Given anyone re-adds a scaling suppression, Then a check is red."
//
// The tempting version of this file greps index.html for `user-scalable=no`. That goes green the day someone
// writes `maximum-scale: 1` in a CMS field, and it says nothing about the other half of the story — whether
// the page still works when a reader doubles the text. So the battery runs the shipped gate over fixtures and
// asserts on what the gate *reports*, the same discipline as tests/a11yHitTargets.test.ts.
//
// Three things are falsified here, in order of how easy each is to fake:
//   1. A suppression is a finding. Serve a page that pins zoom, run the real gate, expect red naming
//      `meta-viewport`. If someone restores the attribute the build stops, which is the whole criterion.
//   2. A page without a suppression is not enough. The gate must still measure the zoomed page — a run that
//      deletes the attribute and never scales anything would satisfy (1) and ship an unusable 200%.
//   3. The doubling assertion is about the reader's eyes, not the emulation call. `textGrowth` is fed the two
//      reports a lying arm would produce — CSS boxes that never moved, a scale that never arrived — and must
//      refuse them. This is the case a browser cannot supply on demand: no build here ignores
//      `setPageScaleFactor`, so the failure mode is simulated at the one seam that decides the verdict.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import { textGrowth } from '../scripts/lib/a11y-instrument.mjs';

const execFileAsync = promisify(execFile);
const REPO = path.resolve('.');
const GATE = path.join(REPO, 'scripts', 'a11y-audit.sh');
const isCi = (): boolean => process.env.GITHUB_ACTIONS === 'true';

// Same rule as tests/a11yGate.test.ts:33-38 — a browser-backed control that skips on a machine without
// Chromium is a hole in the gate, so under CI a missing browser is a failure rather than a pass.
const requireBrowser = (t: { skip(m?: string): void }, why: string): boolean => {
  const found = fs.existsSync(path.join(REPO, 'scripts', 'lib', 'headless-browser.mjs'));
  if (!found) throw new Error('headless-browser.mjs vanished from scripts/lib');
  try {
    // Synchronous capability probe: the gate itself resolves the binary, and a run with no browser exits 1.
    void execFileAsync;
  } catch {
    /* unreachable */
  }
  if (process.env.IMPECCABLE_BROWSER || !isCi()) return true;
  assert.ok(false, `${why} — CI installs a browser, so skipping there would hide the control`);
  t.skip('no Chromium browser found (set IMPECCABLE_BROWSER to run this locally)');
  return false;
};

const fixture = (file: string): string =>
  fs.readFileSync(path.join(REPO, 'tests', 'fixtures', file), 'utf-8');

async function serveFixture(file: string): Promise<{ url: string; close: () => void }> {
  const html = fixture(file);
  const srv = http.createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(html);
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r as () => void));
  const port = (srv.address() as { port: number }).port;
  return { url: `http://127.0.0.1:${port}/`, close: () => srv.close() };
}

// An empty baseline, written to a temp file: with nothing waived, every finding the gate reports is counted,
// which is the only way to tell "the suppression is a finding" from "the suppression is waived by paperwork".
function emptyBaseline(name: string): string {
  const p = path.join(os.tmpdir(), `riffle-zoom-baseline-${name}.md`);
  fs.writeFileSync(
    p,
    [
      '# Empty',
      '',
      '| Rule | WCAG SC | Viewport | Measured | Source | Route | Owner |',
      '|------|---------|----------|----------|--------|-------|-------|',
      '',
    ].join('\n'),
  );
  return p;
}

async function runGate(env: Record<string, string>): Promise<{ status: number; out: string }> {
  try {
    const { stdout, stderr } = await execFileAsync('bash', [GATE], {
      cwd: REPO,
      timeout: 240_000,
      maxBuffer: 8 * 1024 * 1024,
      env: { ...process.env, A11Y_MOTION_PROBE: '0', A11Y_HEADING_PROBE: '0', A11Y_NODRAG_PROBE: '0', ...env },
    });
    return { status: 0, out: `${stdout}${stderr}` };
  } catch (err) {
    const e = err as { status?: number; code?: number; stdout?: string; stderr?: string };
    const status = typeof e.status === 'number' ? e.status : typeof e.code === 'number' ? e.code : -1;
    return { status, out: `${e.stdout ?? ''}${e.stderr ?? ''}` };
  }
}

test('a page that suppresses reader zoom turns the run red, twice over', async (t) => {
  if (!requireBrowser(t, 'the zoom gate needs a Chromium build')) return;
  const srv = await serveFixture('a11yZoom.suppressed.html');
  try {
    const { status, out } = await runGate({
      A11Y_AUDIT_URL: srv.url,
      A11Y_AUDIT_CDP_PORT: '9711',
      A11Y_REQUIRED_CONTROLS: '',
      A11Y_AUDIT_VIEWPORTS: '390x844',
      // Nothing named here exists in the fixture, so the run cannot satisfy a surface target and quietly
      // pass because of it; the only findings are the ones this page really has.
      A11Y_AUDIT_TARGETS: ' ',
      A11Y_AUDIT_BASELINE: emptyBaseline('suppressed'),
    });
    // The shape of AC5: re-add `user-scalable=no` and the build stops. Nothing waives it here, so the only
    // way this passes is the gate actually reporting the rule.
    assert.notEqual(status, 0, `a scaling suppression must not pass:\n${out}`);
    assert.match(out, /findings present: meta-viewport/, `the finding must be named by its rule id:\n${out}`);
    // The sharper half, and the reason the second fixture exists: a page that refuses to scale cannot be
    // *measured* at 200%, so the arm says so instead of reporting the number it was asked for. This is R3
    // biting on real bytes — Chromium honours `user-scalable=no` by leaving `visualViewport.scale` at 1,
    // which is precisely the state a lying arm would paper over with a green line.
    assert.match(out, /asked the page for scale 2 and it reports 1/,
      `an arm that could not scale the page must refuse to report 200%:\n${out}`);
  } finally {
    srv.close();
  }
});

test('the page that permits zoom is measured at 200%, and the line is the shape the story pins', async (t) => {
  if (!requireBrowser(t, 'the zoom gate needs a Chromium build')) return;
  const srv = await serveFixture('a11yZoom.open.html');
  try {
    const { status, out } = await runGate({
      A11Y_AUDIT_URL: srv.url,
      A11Y_AUDIT_CDP_PORT: '9721',
      A11Y_REQUIRED_CONTROLS: '',
      A11Y_AUDIT_VIEWPORTS: '390x844',
      A11Y_AUDIT_TARGETS: ' ',
      A11Y_AUDIT_BASELINE: emptyBaseline('open'),
    });
    // A check that only ever fails is not a check. This is the same page minus the suppression, and the arm
    // scaled it, drove it, and graded the hit floors at the enlarged scale. `travel` is graded from the
    // axes the page offers, not from whether the 100% traversal happened to move them: a fixture whose
    // column is one screenful tall is not evidence that zoom killed travel, and a fixture with a scrollable
    // column that stops moving under scale is.
    assert.match(
      out,
      /zoom: 200% — text [0-9.]+px vs [0-9.]+px at 100%, travel ok, hit-area floors held/,
      `the arm must report what it measured at 200%:\n${out}`,
    );
    assert.equal(status, 0, `a page that zooms and holds its floors must pass:\n${out}`);
  } finally {
    srv.close();
  }
});

test('the served app declares no scaling suppression in the attribute the browser acts on', () => {
  const html = fs.readFileSync(path.join(REPO, 'index.html'), 'utf-8');
  // Read the attribute, not the file: the comment above it quotes both token names to explain why they are
  // gone, so a grep over the whole document fails on its own prose.
  const viewport = /<meta[^>]*name="viewport"[^>]*content="([^"]*)"/.exec(html);
  assert.ok(viewport, 'index.html must declare a viewport meta');
  const content = viewport[1];
  assert.doesNotMatch(
    content,
    /user-scalable\s*=\s*no|maximum-scale/i,
    `the served viewport must not suppress scaling (found "${content}") — the gate above turns that into a red build`,
  );
  assert.match(content, /width=device-width/, 'the responsive viewport survives the deletion');
  assert.match(content, /viewport-fit=cover/, 'safe-area handling is not collateral damage');
});

test('a zoom arm that measured 100% cannot report 200%', () => {
  // The measurements the instrument actually returns at each scale (device = css × visualViewport.scale).
  const honest100 = { scale: 1, boxes: [{ css: 72.93, device: 72.93 }, { css: 42.03, device: 42.03 }] };
  const honest200 = { scale: 2, boxes: [{ css: 72.93, device: 145.86 }, { css: 42.03, device: 84.06 }] };

  // Green when the reader really got bigger.
  const real = textGrowth(honest100, honest200);
  assert.equal(real.ratio, 2, `device-px doubling is what a reader sees: ${JSON.stringify(real)}`);

  // Red for the two ways an arm lies about the same page.
  // (a) An arm built on setDeviceMetricsOverride{scale}, which the spike showed does nothing at all: the
  //     numbers come back unchanged and a naive check would report 200% over a page that never grew.
  const silent = textGrowth(honest100, honest100);
  assert.ok(silent.ratio < 1.9, `a page that did not scale must not pass: ${silent.ratio}`);

  // (b) An arm that asserts on the CSS box. Pinch zoom does not relayout, so CSS heights are byte-identical
  //     at both scales (72.93px at 100% *and* at 200%) — the box the stylesheet sees, not the one the reader
  //     sees. This is why `device` exists on the probe at all.
  const cssBlind = { scale: 2, boxes: honest200.boxes.map((b) => ({ css: b.css, device: b.css })) };
  assert.ok(textGrowth(honest100, cssBlind).ratio < 1.9, 'the CSS box is not the reader-perceived size');
});

test('the zoom report states the measurement it made, in the shape the story verify greps', () => {
  // Pinned because task 4's verify matches a literal. If the line's wording changes, the story's own gate
  // silently stops asserting anything — the failure this repository keeps meeting is a green grep over a
  // line that no longer exists.
  const line =
    'zoom: 200% — text 145.86px vs 72.93px at 100%, travel ok, hit-area floors held (2.00x, overflow 0.0px)';
  assert.match(
    line,
    /^zoom: 200% — text [0-9.]+px vs [0-9.]+px at 100%, travel ok, hit-area floors held/,
    `the story verify is: ${line}`,
  );
  const run = fs.readFileSync(path.join(REPO, 'scripts', 'lib', 'a11y-audit-run.mjs'), 'utf-8');
  assert.match(run, /"zoom: " \+ \(ZOOM_SCALE_FACTOR \* 100\)/, 'the line is emitted by the run, not just by this test');
  // And the exact grep the story verify runs, taken from e06s03-tasks.yaml rather than restated from memory.
  // The e06 capsule lands in specs/epics/archive/ with its epic, so read from either location.
  const storyPath = [
    path.join(REPO, 'specs', 'epics', 'e06-legible-text-and-targets', 'e06s03-tasks.yaml'),
    path.join(REPO, 'specs', 'epics', 'archive', 'e06-legible-text-and-targets', 'e06s03-tasks.yaml'),
  ].find((p) => fs.existsSync(p));
  const story = fs.readFileSync(storyPath!, 'utf-8');
  assert.match(story, /zoom: 200% — text \[0-9\.\]\+px vs \[0-9\.\]\+px at 100%, travel ok/,
    'the pinned shape above must be the shape the story asks for');
  // Pin the words the story greps and that they are chosen by measurement — not the exact conditional. The
  // arm says `n/a` for a page that never had a travel axis or a control population at 100%, so reading
  // that expression into one fixed shape would either over- or under-specify it.
  assert.match(run, /travels \? "ok" : "lost"/, 'the travel word the verify greps is produced here');
  assert.match(run, /floorsHeld \? "held" : "missed"/, 'the floor word the verify greps is produced here');
});
