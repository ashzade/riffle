// story: e05s01
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import net from 'node:net';
import { parseBaseline } from '../scripts/lib/a11y-baseline.mjs';
import { requireBrowserFor } from './browserGate.ts';

// scripts/a11y-audit.sh is the gate that initiative i02 is graded against: ADR-0001 commits the reader
// surface to WCAG 2.2 AA and lists eleven obligations nothing currently evaluates. scripts/feed-audit.sh
// runs a real browser but says so itself at :209 — "Accessibility is *not* judged here".
//
// Three rules govern this file, all inherited from tests/feedAuditGate.test.ts:
//   1. The exit contract must be falsifiable in both directions. 0 has to be *reachable*, or a gate that
//      always reports "harness failure" looks identical to a gate that passed.
//   2. A missing measurement instrument is never a pass. If axe did not load, the run must exit 1; the
//      planning run found that window.axe does not survive Page.navigate, so an implementation that
//      injects before navigation reports every page clean.
//   3. Nothing may depend on which machine runs it. Browser-backed tests declare that dependency and
//      skip with a reason locally, and fail under CI, where a skip would be a quiet hole.
const REPO = path.resolve('.');
const GATE = path.join(REPO, 'scripts', 'a11y-audit.sh');
// The probe lives in tests/browserGate.ts so this suite and tests/a11yZoom.test.ts cannot diverge again
// (BUG-2026-12-08T19-56-16Z cause A: the zoom suite's private copy never probed and failed under CI).
const requireBrowser = (t: { skip(m?: string): void }, why: string): boolean => requireBrowserFor(t, why);

async function runGate(env: Record<string, string> = {}): Promise<{ status: number; out: string }> {
  // Spawn detached and kill the process *group* on timeout: execFile's timeout kills only the
  // bash wrapper, leaving the node runner (and its Chromium) alive on the CDP port — the
  // orphaned-browser half of the a11yGate hang. A group kill takes the whole tree down.
  const child = spawn('bash', [GATE], {
    cwd: REPO,
    detached: true,
    env: { ...process.env, A11Y_MOTION_PROBE: '0', A11Y_HEADING_PROBE: '0', A11Y_NODRAG_PROBE: '0', ...env },
  });
  let out = '';
  child.stdout?.on('data', (d: Buffer) => { out += d.toString(); });
  child.stderr?.on('data', (d: Buffer) => { out += d.toString(); });
  const timer = setTimeout(() => {
    try { process.kill(-child.pid!, 'SIGKILL'); } catch { /* already gone */ }
  }, 240_000);
  const status = await new Promise<number>((resolve) => {
    child.once('error', () => resolve(-1));
    child.once('exit', (code) => resolve(typeof code === 'number' ? code : -1));
  });
  clearTimeout(timer);
  return { status, out };
}

type FixtureRoute = { contentType: string; body: string; base64?: boolean };

function fixtureServer(file: string, routes: Record<string, FixtureRoute> = {}): Promise<{ url: string; close: () => void }> {
  const html = fs.readFileSync(path.join(REPO, 'tests', 'fixtures', file), 'utf-8');
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      // Routed paths answer with real bytes, because an image that fails to *decode* would exercise the
      // error path without any interception at all and make the control prove nothing.
      const route = routes[String(req.url ?? '/').split('?')[0]];
      if (route) {
        res.writeHead(200, { 'content-type': route.contentType });
        res.end(route.base64 ? Buffer.from(route.body, 'base64') : route.body);
        return;
      }
      res.writeHead(200, { 'content-type': 'text/html' }).end(html);
    });
    // No keep-alive: close() must not wait on Chrome's idle sockets after the gate ends,
    // or the test file's event loop stays open past the last assertion.
    server.keepAliveTimeout = 0;
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      resolve({ url: `http://127.0.0.1:${port}/`, close: () => server.close() });
    });
  });
}

const cardSource = fs.readFileSync(path.join(REPO, 'src/components/cards/SummaryCard.tsx'), 'utf8');

test('the gate is wired up and keeps the 0/1/2 contract distinct', () => {
  // Structural half. Acceptance 2 is "the gate exits 0 rather than exiting 1", and that is only a real
  // distinction if the script can produce three different codes at all — so pin the shape here, where it
  // fails without a browser, and let the behavioural tests below prove each arm is reachable.
  assert.ok(fs.existsSync(GATE), `missing ${path.relative(REPO, GATE)}: the gate this story exists to add`);
  const script = fs.readFileSync(GATE, 'utf-8');
  assert.match(script, /EXIT_CODE=0/, 'the clean arm must be able to produce 0');
  assert.match(script, /EXIT_CODE=1/, 'the harness arm must be able to produce 1');
  assert.match(script, /EXIT_CODE=2/, 'the findings arm must be able to produce 2');
  // Cross-viewport honesty (r4 review P1): the clean arm fires only from an all-clean state, so a later
  // clean viewport can never overwrite an earlier finding and exit 0 while the banner says "findings".
  assert.ok(
    /elif \[\[ "\$overall" -eq 0 \]\]; then\n\s*(#.*)?\n?\s*EXIT_CODE=0/.test(script) ||
      !/elif \[\[ "\$overall" -ne 1 \]\]; then/.test(script),
    'the clean arm must not fire once overall already records a finding (exit code agrees with the banner)',
  );
  // e05s01#3's contract is that this wrapper *reuses* the shared harness instead of launching Chromium
  // itself. The launch moved into scripts/lib/headless-browser.mjs, so the wrapper now names the entry
  // point only in a precondition — and that precondition is load-bearing: without it a renamed export
  // surfaces as an import error deep in the runner rather than this gate's own exit 1.
  assert.match(
    script,
    /export function launchHeadlessChrome/,
    'the wrapper must verify the harness entry point it launches through, or the harness-failure arm cannot reach a broken harness',
  );
  // One declaration of the harness path: the precondition and the resolver must not be free to drift apart
  // and check/launch different files.
  assert.match(
    script,
    /A11Y_AUDIT_RESOLVER="\$HARNESS"/,
    'the resolver handed to the runner must be the path this wrapper already checked',
  );
  // ADR-0001 names the conformance level; a gate that graded AAA would fail the surface for reasons the
  // project did not accept, and a gate that graded only A would pass the eleven listed obligations.
  assert.match(script, /wcag2a/, 'the gate must run the WCAG 2 A bucket');
  assert.match(script, /wcag2aa/, 'the gate must run the WCAG 2 AA bucket');
  assert.match(script, /wcag22aa/, 'the gate must run the WCAG 2.2 AA bucket');
  // The flagship hint is named by the copy at src/components/cards/SummaryCard.tsx:543, not by the colour
  // class — e06 obligation 2 exists to repaint that class, and a gate addressed by it would report the
  // surface absent on exactly the commit that fixes it (BUG-2026-12-01T16-15-00Z). Both halves are pinned:
  // the copy the gate looks for, and the fact that the hint is no longer a translucent wash. The colour
  // moved to opaque ink when the pixel oracle measured it at 3.02:1 and then 3.4:1 (BUG-2026-11-28T13-50-00Z,
  // BUG-2026-12-01T16-15-00Z); a gate that pinned the old class would pass the regression and fail the fix.
  assert.match(script, /text:flip cards/, 'the default named target must be the flagship hint copy from src/components/cards/SummaryCard.tsx:543');
  assert.match(
    cardSource,
    /text-\[#5B6B61\]">\n\s*\u2190 \u2192 flip cards/,
    "the gate's copy anchor must still be the words SummaryCard renders",
  );
  assert.doesNotMatch(
    cardSource,
    /text-\[#5B6B61\]\/\d+">\n\s*\u2190 \u2192 flip cards/,
    'the flagship hint must not go back to a translucent wash: over a topic gradient it measures 3.4:1',
  );
  assert.doesNotMatch(
    script,
    /A11Y_DEFAULT_TARGETS=.*text-\[#5B6B61\]/,
    "a colour class must not be the gate's handle on the flagship surface",
  );
  // Task 4: both viewports always, because e02's layout contract makes the two branches different products.
  assert.match(script, /390x844 1280x800/, 'the gate must scan the phone and the wide read in one run');
});

test('the report names every viewport it scanned', async (t) => {
  // Acceptance 4. One browser per viewport, one result block each: a report that quietly dropped the
  // narrow pass would look identical to a narrow pass with nothing to say.
  if (!requireBrowser(t, 'the a11y gate needs a Chromium build')) return;
  const srv = await fixtureServer('a11yGate.clean.html');
  try {
    const { status, out } = await runGate({
      A11Y_AUDIT_URL: srv.url,
      A11Y_AUDIT_CDP_PORT: '9520',
      A11Y_REQUIRED_CONTROLS: '',
      // A control fixture is a page, not the app: it promises no named surface, so the
      // fail-closed rule for a missing flagship does not apply here.
      A11Y_AUDIT_TARGETS: '',
    });
    assert.equal(status, 0, `expected exit 0 for the control fixture, got ${status}:\n${out}`);
    assert.match(out, /390x844 — clean/, 'the phone viewport must appear in the report');
    assert.match(out, /1280x800 — clean/, 'the wide viewport must appear in the report');
    assert.match(out, /across 2 viewport\(s\)/, 'the summary must state how much of the surface was covered');
  } finally {
    srv.close();
  }
});

test('a target this viewport does not put on screen is reported so, and not graded', async (t) => {
  // Acceptance 5, and the reason the hint's absence has to be a different word from "clean". The fixture
  // puts the hint in the DOM only at >= 1024 CSS px, the way SummaryCard's `isWide` branch does, so the
  // narrow pass has nothing to look at. Reporting "0 findings" there would claim a phone surface was
  // measured when it never was.
  if (!requireBrowser(t, 'the a11y gate needs a Chromium build')) return;
  const srv = await fixtureServer('a11yGate.wideOnlyHint.html');
  try {
    const { status, out } = await runGate({
      A11Y_AUDIT_URL: srv.url,
      A11Y_AUDIT_CDP_PORT: '9524',
      A11Y_REQUIRED_CONTROLS: '',
      A11Y_AUDIT_TARGETS: 'flagship-hint=p[class*="text-[#5B6B61]/70"]',
    });
    assert.match(
      out,
      /390x844 — required surface not graded: flagship-hint — no node on this page matched its selector/,
      `the narrow viewport must say the hint was never there:\n${out}`,
    );
    assert.match(out, /1280x800 — flagship-hint on screen/, 'the wide viewport must say it graded the hint');
    // A surface promised at every viewport and absent at one is a red run, not a clean narrow pass. A
    // flagship that genuinely only exists on desktop is scoped `label@1280x800=` instead.
    assert.equal(status, 1, `an ungraded required surface cannot report clean:\n${out}`);
  } finally {
    srv.close();
  }
});

test('the gate exits 2 and names color-contrast for a fixture with a known AA violation', async (t) => {
  // Acceptance 1. The fixture fails exactly one rule, so a run that exits 2 without naming
  // color-contrast found something else, and a run that exits 0 did not grade contrast at all.
  if (!requireBrowser(t, 'the a11y gate needs a Chromium build')) return;
  const srv = await fixtureServer('a11yGate.violation.html');
  try {
    const { status, out } = await runGate({
      A11Y_AUDIT_URL: srv.url,
      A11Y_AUDIT_CDP_PORT: '9528',
      A11Y_AUDIT_VIEWPORTS: '390x844',
      A11Y_REQUIRED_CONTROLS: '',
    });
    assert.equal(status, 2, `expected exit 2 (findings present) for the violation fixture, got ${status}:\n${out}`);
    assert.match(out, /findings present/, 'the run must report findings, not a harness failure');
    assert.match(out, /color-contrast/, 'the report must name the rule id, not only a count');
  } finally {
    srv.close();
  }
});

test('the gate exits 0 for a page it cannot criticise', async (t) => {
  // Acceptance 2, and the reason the control fixture exists. Asserting 0 rather than 1 is the whole
  // point: without this half, "green" and "broken" are the same observable.
  if (!requireBrowser(t, 'the a11y gate needs a Chromium build')) return;
  const srv = await fixtureServer('a11yGate.clean.html');
  try {
    const { status, out } = await runGate({
      A11Y_AUDIT_URL: srv.url,
      A11Y_AUDIT_CDP_PORT: '9532',
      A11Y_AUDIT_VIEWPORTS: '390x844',
      A11Y_REQUIRED_CONTROLS: '',
      // A control fixture is a page, not the app: it promises no named surface, so the
      // fail-closed rule for a missing flagship does not apply here.
      A11Y_AUDIT_TARGETS: '',
    });
    assert.equal(status, 0, `expected exit 0 (clean) for the control fixture, got ${status}:\n${out}`);
    assert.match(out, /clean — no WCAG AA findings/, 'a clean scan must say so in the words the contract uses');
  } finally {
    srv.close();
  }
});

// story: e05s02 — the four contrast arms and the driver.
//
// specs/bugs/BUG-2026-12-01T15-40-00Z recorded two ways this gate could print "clean" while having
// measured nothing. axe cannot take a colour difference across a gradient, so it files those nodes under
// `incomplete`, and the gate read only `violations` — a pass meant "the instrument had no opinion". And
// the summary slide, where the flagship keyboard hint lives, is mounted lazily, so the gate graded slide
// one of a deck and reported the rest of the product as unmeasured. Both arms are pinned below by
// fixture pairs, because a single fixture cannot tell a real measurement from a guess.
test('a gradient ground is graded, not skipped: faint ink exits 2 with the measured ratio', async (t) => {
  // The red half of the oracle pair. #cfe8d5→#cfe2f4 ground, #5B6B61 ink at 70% alpha: the blend is
  // 2.6:1 against the darker stop and 2.55:1 against the lighter one, so the verdict cannot depend on
  // which stop the oracle lands on. Before this change the run exited 0 and said "not counted as
  // findings"; the AA promise on this text was never measured.
  if (!requireBrowser(t, 'the a11y gate needs a Chromium build')) return;
  const srv = await fixtureServer('a11yGate.gradientLowContrast.html');
  try {
    const { status, out } = await runGate({
      A11Y_AUDIT_URL: srv.url,
      A11Y_AUDIT_CDP_PORT: '9536',
      A11Y_AUDIT_VIEWPORTS: '390x844',
      A11Y_REQUIRED_CONTROLS: '',
      A11Y_AUDIT_TARGETS: '',
    });
    assert.equal(
      status,
      2,
      `faint ink on a gradient must be a finding, not an unmeasured skip. Got ${status}:\n${out}`,
    );
    assert.match(out, /color-contrast/, 'the report must name the rule it measured');
    // The number is the point: "findings present" without a ratio is unfalsifiable.
    const ratio = /\b([0-9]+\.?[0-9]*)\s*:\s*1/.exec(out);
    assert.ok(ratio, `the report must state the measured contrast ratio:\n${out}`);
    assert.ok(
      Math.abs(Number(ratio[1]) - 2.6) <= 0.4,
      `measured ratio should sit near the 2.6:1 the ink blends to, got ${ratio[1]}:\n${out}`,
    );
    assert.doesNotMatch(out, /not counted as findings/, 'unmeasured contrast may not be filed as a note');
  } finally {
    srv.close();
  }
});

test('a gradient ground is graded, not failed by reflex: readable ink exits 0 with its ratio', async (t) => {
  // The guard against an oracle that grades a gradient by always shouting. Same ground as the fixture
  // above, opaque #10231A ink: 12.65:1 / 12.4:1 against the two stops. The gate must clear it AND show
  // the measurement, because a silent 0 is indistinguishable from the silent 0 that hid the bug.
  if (!requireBrowser(t, 'the a11y gate needs a Chromium build')) return;
  const srv = await fixtureServer('a11yGate.gradientHighContrast.html');
  try {
    const { status, out } = await runGate({
      A11Y_AUDIT_URL: srv.url,
      A11Y_AUDIT_CDP_PORT: '9540',
      A11Y_AUDIT_VIEWPORTS: '390x844',
      A11Y_REQUIRED_CONTROLS: '',
      A11Y_AUDIT_TARGETS: '',
    });
    assert.equal(status, 0, `expected exit 0 for AA-passing ink on a gradient, got ${status}:\n${out}`);
    const ratio = /\b([0-9]+\.?[0-9]*)\s*:\s*1/.exec(out);
    assert.ok(ratio, `a graded node must report its measured ratio even when it passes:\n${out}`);
    assert.ok(
      Number(ratio[1]) >= 11,
      `measured ratio should sit near 12.4:1, got ${ratio[1]}:\n${out}`,
    );
  } finally {
    srv.close();
  }
});

test('contrast no instrument can grade is a harness failure, never a clean run', async (t) => {
  // The third arm, and the one that keeps the oracle honest about its own blind spots. `color: transparent`
  // over a gradient produces no glyph pixels at all, so background subtraction has nothing to compare and
  // correctly declines. Declining must cost the run its pass: the alternative is a gate that grades the
  // readable cases and quietly waves through whatever it cannot see.
  if (!requireBrowser(t, 'the a11y gate needs a Chromium build')) return;
  const srv = await fixtureServer('a11yGate.gradientUndecidable.html');
  try {
    const { status, out } = await runGate({
      A11Y_AUDIT_URL: srv.url,
      A11Y_AUDIT_CDP_PORT: '9544',
      A11Y_AUDIT_VIEWPORTS: '390x844',
      A11Y_REQUIRED_CONTROLS: '',
    });
    assert.equal(
      status,
      1,
      `unresolved contrast must not read as clean, got ${status}:\n${out}`,
    );
    assert.doesNotMatch(out, /clean/, 'a run that could not measure may not call the page clean');
    assert.match(out, /contrast unresolved/, `the report must say contrast went unmeasured:\n${out}`);
  } finally {
    srv.close();
  }
});

test('the gate drives the deck to the summary slide before it grades', async (t) => {
  // The second gap in the same bug: a swipe deck mounts its summary slide lazily (TopicRow keeps one
  // slide either side of the active index), so the flagship hint — the very surface e05 exists to
  // guarantee — never existed at scan time. The fixture renders that contract: the hint lives only on the
  // last slide, reachable through the real ← → handler. A gate that only loads the URL reports it absent.
  if (!requireBrowser(t, 'the a11y gate needs a Chromium build')) return;
  const srv = await fixtureServer('a11yGate.keyDrivenDeck.html');
  try {
    const { out } = await runGate({
      A11Y_AUDIT_URL: srv.url,
      A11Y_AUDIT_CDP_PORT: '9548',
      A11Y_AUDIT_VIEWPORTS: '1280x800',
      A11Y_REQUIRED_CONTROLS: '',
      A11Y_AUDIT_TARGETS: 'flagship-hint=p[class*="text-[#5B6B61]/70"]',
    });
    assert.match(
      out,
      /1280x800 — flagship-hint on screen/,
      `driving to the summary slide must make the hint gradeable:\n${out}`,
    );
  } finally {
    srv.close();
  }
});

test('the named flagship surface is measured from its own pixels, not only by axe', async (t) => {
  // Two instruments, one number. axe grades this node correctly *when it is inside the viewport* — it
  // parses oklab, lab(), color-mix() and element opacity, all of which I assumed it would choke on. What it
  // will not do is evaluate text outside the viewport: on the live feed the summary slide sat at x=1376 in a
  // 1280-wide window, so the node landed in no bucket at all and a green gate meant nothing had been
  // measured. The gate therefore measures any surface it was told to protect from its own pixels, whatever
  // axe decided to report, so the flagship number is on the record either way.
  //
  // The number itself is the acceptance criterion: 3.02:1, hand-computed from (140,151,144) against
  // (255,255,255) as 3.024, against a 4.5:1 AA floor for 11px text.
  if (!requireBrowser(t, 'the a11y gate needs a Chromium build')) return;
  const srv = await fixtureServer('a11yGate.flagshipOklab.html');
  try {
    const { status, out } = await runGate({
      A11Y_AUDIT_URL: srv.url,
      A11Y_AUDIT_CDP_PORT: '9552',
      A11Y_AUDIT_VIEWPORTS: '390x844',
      A11Y_REQUIRED_CONTROLS: '',
      // These fixtures stand in for pages, not for the app, so they demand no named surface: the gate's
      // fail-closed rule treats a promised-and-missing surface as red, and that is tested on its own.
      A11Y_AUDIT_TARGETS: 'flagship-hint=p.hint',
    });
    assert.equal(
      status,
      2,
      `3.02:1 ink is below the 4.5:1 AA floor, so a run that measured it must not pass:\n${out}`,
    );
    const measured = /contrast graded from pixels for a named surface[^\n]*measured (\d+\.\d{2}):1/.exec(out);
    assert.ok(
      measured,
      `the gate must report its own pixel measurement of the named surface, not merely echo axe:\n${out}`,
    );
    assert.ok(
      Math.abs(Number(measured[1]) - 3.02) <= 0.05,
      `the flagship hint must measure within 0.05 of the 3.02:1 the bug recorded, got ${measured[1]}:\n${out}`,
    );
    assert.match(out, /color-contrast/, 'the finding must name the rule');
  } finally {
    srv.close();
  }
});

test('the gate exits 1 and never reports clean when the axe global is absent', async (t) => {
  // Acceptance 3, and the failure mode the planning run actually measured: window.axe does not survive
  // Page.navigate, so a gate that injects before navigation evaluates nothing and returns 0 for every
  // page in the project. A11Y_AXE_SRC points the injector at a file that does not exist, which is how
  // this test makes the instrument go missing on purpose.
  if (!requireBrowser(t, 'the a11y gate needs a Chromium build')) return;
  const srv = await fixtureServer('a11yGate.clean.html');
  try {
    const { status, out } = await runGate({
      A11Y_AUDIT_URL: srv.url,
      A11Y_AUDIT_CDP_PORT: '9556',
      A11Y_AUDIT_VIEWPORTS: '390x844',
      A11Y_REQUIRED_CONTROLS: '',
      A11Y_AXE_SRC: path.join(REPO, 'tests', 'fixtures', 'a11y-gate-axe-deliberately-absent.js'),
    });
    assert.equal(status, 1, `a missing measurement instrument must be a harness failure, got ${status}:\n${out}`);
    assert.doesNotMatch(out, /clean/, 'a run that graded nothing must not describe the page as clean');
    assert.match(out, /axe/, 'the failure must name the instrument that went missing');
  } finally {
    srv.close();
  }
});

// story: e05s02 — task 3, the disarm case.
//
// A gate that opens red on findings predating it is a gate that gets switched off, so the baseline exists
// to make red mean "new". That only holds if the baseline cannot be quietly disarmed, and the two ways it
// could be are pinned here: emptied, and widened from the audited route into a project-wide suppression.
// tests/feedAuditGate.test.ts:511 pins the same shape for the legibility gate.
// What the violation fixture actually measures. Stated once because the gate now waives contrast by
// ratio: a hardcoded number in a row would silently turn a waiver test into a verdict test the next time
// the fixture is restyled. `#cccccc` on `#ffffff` is 1.6:1.
const VIOLATION_RATIO = '1.6';

const baselineDir = fs.mkdtempSync(path.join(os.tmpdir(), 'a11y-baseline-'));
const writeBaseline = (name: string, body: string): string => {
  const file = path.join(baselineDir, name);
  fs.writeFileSync(file, body);
  return file;
};

const waivedRow = (route: string, viewport = '480x320') => [
  '| Rule | WCAG SC | Viewport | Measured | Source | Route | Owner |',
  '|------|---------|----------|----------|--------|-------|-------|',
  `| color-contrast | 1.4.3 | ${viewport} | ${VIOLATION_RATIO}:1 | tests/fixtures/a11yGate.violation.html:1 | ${route} | e06 (obligation 2) |`,
  '',
].join('\n');

test('a finding the baseline waives stays visible in the report and off the verdict', async (t) => {
  if (!requireBrowser(t, 'the a11y gate needs a Chromium build')) return;
  const srv = await fixtureServer('a11yGate.violation.html');
  try {
    const { status, out } = await runGate({
      A11Y_AUDIT_URL: `${srv.url}feed`,
      A11Y_AUDIT_CDP_PORT: '9560',
      A11Y_REQUIRED_CONTROLS: '',
      A11Y_AUDIT_VIEWPORTS: '480x320',
      A11Y_AUDIT_TARGETS: '',
      A11Y_AUDIT_BASELINE: writeBaseline('covered.md', waivedRow('/feed')),
    });
    assert.equal(status, 0, `expected the waived finding not to be red:\n${out}`);
    // The waiver must be *said*. A run that silently drops a finding is how a baseline becomes a mute
    // button; the reader has to be able to see what is being carried and by whom.
    assert.match(out, /waived/, `the report must announce the waiver:\n${out}`);
    assert.match(out, /e06/, `the report must name the owner behind the waiver:\n${out}`);
    assert.doesNotMatch(out, /clean/, 'a run carrying a waived finding is not clean, it is waived');

    // The record is markdown, and a reviewer reads the report. A cell written with inline code — the
    // shipped flagship row spells its ink as `#8c9790` — must not print with half its markers stripped:
    // un-adorning only the ends of a cell leaves "ink `#8c9790 on ground `#ffffff at", which reads as a
    // broken sentence over a value that is supposed to be evidence.
    const codeRow = [
      '| Rule | WCAG SC | Viewport | Measured | Source | Route | Owner |',
      '|------|---------|----------|----------|--------|-------|-------|',
      `| color-contrast | 1.4.3 | 480x320 | ${VIOLATION_RATIO}:1 — ink \`#8c9790\` on ground \`#ffffff\` | tests/fixtures/a11yGate.violation.html:1 | /feed | e06 (obligation 2) |`,
      '',
    ].join('\n');
    const styled = await runGate({
      A11Y_AUDIT_URL: `${srv.url}feed`,
      A11Y_AUDIT_CDP_PORT: '9564',
      A11Y_REQUIRED_CONTROLS: '',
      A11Y_AUDIT_VIEWPORTS: '480x320',
      A11Y_AUDIT_TARGETS: '',
      A11Y_AUDIT_BASELINE: writeBaseline('inline-code.md', codeRow),
    });
    assert.equal(styled.status, 0, `an inline-code cell must still waive its finding:\n${styled.out}`);
    assert.match(styled.out, /on ground #ffffff/, `the recorded value must stay readable:\n${styled.out}`);
    assert.doesNotMatch(styled.out, /`/, `the report must not carry markdown markers:\n${styled.out}`);
  } finally {
    srv.close();
  }
});

test('an emptied baseline does not read as clean', async (t) => {
  if (!requireBrowser(t, 'the a11y gate needs a Chromium build')) return;
  const srv = await fixtureServer('a11yGate.violation.html');
  try {
    const { status, out } = await runGate({
      A11Y_AUDIT_URL: `${srv.url}feed`,
      A11Y_AUDIT_CDP_PORT: '9568',
      A11Y_REQUIRED_CONTROLS: '',
      A11Y_AUDIT_VIEWPORTS: '480x320',
      A11Y_AUDIT_TARGETS: '',
      A11Y_AUDIT_BASELINE: writeBaseline('empty.md', '# A11Y baseline\n\nNo rows yet.\n'),
    });
    assert.equal(status, 2, `the same page with no waiver row must be red, got ${status}:\n${out}`);
    assert.match(out, /findings present/, 'the finding must still be reported, not swallowed');
  } finally {
    srv.close();
  }
});

test('a surface the reader reaches by scrolling is graded, not reported as absent', async (t) => {
  if (!requireBrowser(t, 'the a11y gate needs a Chromium build')) return;
  const srv = await fixtureServer('a11yGate.fold.html');
  const empty = writeBaseline('no-rows.md', [
    '| Rule | WCAG SC | Viewport | Measured | Source | Route | Owner |',
    '|------|---------|----------|----------|--------|-------|-------|',
    '',
  ].join('\n'));
  try {
    const { status, out } = await runGate({
      A11Y_AUDIT_URL: `${srv.url}a11yGate.fold.html`,
      A11Y_AUDIT_CDP_PORT: '9572',
      A11Y_REQUIRED_CONTROLS: '',
      A11Y_AUDIT_VIEWPORTS: '390x844',
      A11Y_AUDIT_TARGETS: 'fold-hint=[data-testid="fold-hint"]',
      A11Y_AUDIT_BASELINE: empty,
    });
    // The whole point of the mobile pass: a node the reader must scroll to is not "not on screen". It is
    // the flagship hint at 390x844, and at that size it is the only place the promise is checked.
    assert.match(out, /graded from pixels for a named surface: \[data-testid="fold-hint"\]/,
      `a below-the-fold surface must be graded:\n${out}`);
    assert.doesNotMatch(out, /fold-hint not on screen/, `scrolling must have put the surface on screen:\n${out}`);
    // And grading it must be able to fail the build: 3.02:1 on white is under the floor, and nothing here waives it.
    assert.equal(status, 2, `the below-the-fold violation must be red:\n${out}`);
    assert.match(out, /2\.7|3\.0|3\.02:1/, `the measured ratio should be reported:\n${out}`);
  } finally {
    srv.close();
  }
});

test('an animated layer under the ink is frozen, so the pair of shots measures glyphs', async (t) => {
  if (!requireBrowser(t, 'the a11y gate needs a Chromium build')) return;
  const srv = await fixtureServer('a11yGate.animatedGround.html');
  const empty = writeBaseline('anim-rows.md', [
    '| Rule | WCAG SC | Viewport | Measured | Source | Route | Owner |',
    '|------|---------|----------|----------|--------|-------|-------|',
    '',
  ].join('\n'));
  try {
    const { status, out } = await runGate({
      A11Y_AUDIT_URL: `${srv.url}a11yGate.animatedGround.html`,
      A11Y_AUDIT_CDP_PORT: '9576',
      A11Y_REQUIRED_CONTROLS: '',
      A11Y_AUDIT_VIEWPORTS: '1280x800',
      A11Y_AUDIT_TARGETS:
        'moving-hint@1280x800=[data-testid="moving-ground-hint"],arriving-hint@1280x800=[data-testid="arriving-hint"]',
      A11Y_AUDIT_BASELINE: empty,
    });
    // The ink is declared #10231A. Any other number in the report is the sweep's own colour being read as
    // text, which happens when the two screenshots straddle two phases of an animation.
    const inks = [...out.matchAll(/ink (#\w+) on ground/g)].map((m) => m[1]);
    assert.ok(inks.length >= 2, `both named surfaces must be measured:\n${out}`);
    assert.ok(inks.includes('#10231a'), `the sweep was read as the glyphs:\n${out}`);
    // 4.6:1 for the settled ink; the 12% frame measures ~1.1:1 and would be filed as a violation.
    assert.ok(inks.includes('#5b6b61'), `the fading copy was measured mid-transition, not settled:\n${out}`);
    assert.equal(status, 0, `readable ink must pass:\n${out}`);
  } finally {
    srv.close();
  }
});

test('the mobile column is driven downward, so its below-the-fold tail is graded', async (t) => {
  if (!requireBrowser(t, 'the a11y gate needs a Chromium build')) return;
  const srv = await fixtureServer('a11yGate.keyDrivenColumn.html');
  const empty = writeBaseline('no-rows.md', [
    '| Rule | WCAG SC | Viewport | Measured | Source | Route | Owner |',
    '|------|---------|----------|----------|--------|-------|-------|',
    '',
  ].join('\n'));
  try {
    const { status, out } = await runGate({
      A11Y_AUDIT_URL: `${srv.url}a11yGate.keyDrivenColumn.html`,
      A11Y_AUDIT_CDP_PORT: '9580',
      A11Y_REQUIRED_CONTROLS: '',
      A11Y_AUDIT_VIEWPORTS: '390x844',
      A11Y_AUDIT_TARGETS: 'column-tail@390x844=[data-testid="column-tail"]',
      A11Y_AUDIT_BASELINE: empty,
    });
    // On a phone the topic column is the surface: cards stack vertically in an `overflow-y-scroll snap-y`
    // scroller and ArrowDown is the reader's key. Driving only ArrowRight graded the first screen and
    // reported the rest of the feed as though it had been seen.
    assert.match(out, /drove the column downward/, `the report must say the column was driven:\n${out}`);
    assert.match(out, /graded from pixels for a named surface/, `the below-the-fold tail must be measured:\n${out}`);
    assert.equal(status, 2, `the tail's 3.02:1 must be a finding:\n${out}`);
  } finally {
    srv.close();
  }
});

test('a required surface the gate cannot grade fails a clean run instead of passing it', async (t) => {
  if (!requireBrowser(t, 'the a11y gate needs a Chromium build')) return;
  // A page the gate grades clean, so the only reason left to be red is the promise it could not keep.
  const srv = await fixtureServer('a11yGate.clean.html');
  const empty = writeBaseline('no-rows.md', [
    '| Rule | WCAG SC | Viewport | Measured | Source | Route | Owner |',
    '|------|---------|----------|----------|--------|-------|-------|',
    '',
  ].join('\n'));
  try {
    const control = await runGate({
      A11Y_AUDIT_URL: `${srv.url}a11yGate.clean.html`,
      A11Y_AUDIT_CDP_PORT: '9584',
      A11Y_REQUIRED_CONTROLS: '',
      A11Y_AUDIT_VIEWPORTS: '390x844',
      A11Y_AUDIT_TARGETS: '',
      A11Y_AUDIT_BASELINE: empty,
    });
    assert.equal(control.status, 0, `the fixture must be clean before a target is demanded of it:\n${control.out}`);

    const missing = await runGate({
      A11Y_AUDIT_URL: `${srv.url}a11yGate.clean.html`,
      A11Y_AUDIT_CDP_PORT: '9588',
      A11Y_REQUIRED_CONTROLS: '',
      A11Y_AUDIT_VIEWPORTS: '390x844',
      A11Y_AUDIT_TARGETS: 'ghost-hint=p[data-testid="no-such-surface"]',
      A11Y_AUDIT_BASELINE: empty,
    });
    assert.match(
      missing.out,
      /ghost-hint — no node on this page matched its selector/,
      `the report must name the cause, not just the absence:\n${missing.out}`,
    );
    // "no unwaived findings" over a page where the graded surface never appeared is a safety check that
    // has stopped checking. Exit 2 would mean findings, so the distinct code is the point: nothing about
    // this surface was judged against the standard.
    assert.equal(missing.status, 1, `an ungradeable required surface must not exit clean:\n${missing.out}`);
  } finally {
    srv.close();
  }
});

test('a surface anchored by copy is graded after the class it used to name is repainted', async (t) => {
  if (!requireBrowser(t, 'the a11y gate needs a Chromium build')) return;
  const srv = await fixtureServer('a11yGate.fold.html');
  const empty = writeBaseline('no-rows.md', [
    '| Rule | WCAG SC | Viewport | Measured | Source | Route | Owner |',
    '|------|---------|----------|----------|--------|-------|-------|',
    '',
  ].join('\n'));
  try {
    // The fixture's hint carries `class="below-fold"`, not the `text-[#5B6B61]/70` the live card uses. An
    // anchor written as that class string would report the surface missing the day e06 darkens it, which
    // is the opposite of protection: the gate would go quiet exactly when the fix lands.
    const byCopy = await runGate({
      A11Y_AUDIT_URL: `${srv.url}a11yGate.fold.html`,
      A11Y_AUDIT_CDP_PORT: '9592',
      A11Y_REQUIRED_CONTROLS: '',
      A11Y_AUDIT_VIEWPORTS: '390x844',
      A11Y_AUDIT_TARGETS: 'fold-hint=text:flip cards',
      A11Y_AUDIT_BASELINE: empty,
    });
    assert.match(
      byCopy.out,
      /fold-hint on screen/,
      `copy is the reader-visible handle, so a recoloured class must not hide the surface:\n${byCopy.out}`,
    );
    assert.match(
      byCopy.out,
      /contrast graded from pixels for a named surface: \[data-a11y-anchor='fold-hint'\]/,
      `the anchored node must be the one the oracle samples:\n${byCopy.out}`,
    );

    const byMovedCopy = await runGate({
      A11Y_AUDIT_URL: `${srv.url}a11yGate.fold.html`,
      A11Y_AUDIT_CDP_PORT: '9596',
      A11Y_REQUIRED_CONTROLS: '',
      A11Y_AUDIT_VIEWPORTS: '390x844',
      A11Y_AUDIT_TARGETS: 'fold-hint=text:swipe for the full story',
      A11Y_AUDIT_BASELINE: empty,
    });
    // Exit 2 here (the fixture's own 3.02:1 hint) and exit 1 both mean the run refused to call itself clean;
    // 0 would mean a surface nobody could find was graded anyway.
    assert.notEqual(byMovedCopy.status, 0, `copy the reader is never shown must not exit clean:\n${byMovedCopy.out}`);
    assert.match(
      byMovedCopy.out,
      /fold-hint — no text on this page carried this copy;.*anchor text: "swipe for the full story"/,
      `the report must name the copy that went missing, not the harness's own tag:\n${byMovedCopy.out}`,
    );
  } finally {
    srv.close();
  }
});

test('a target is demanded only at the viewport whose layout renders it', async (t) => {
  if (!requireBrowser(t, 'the a11y gate needs a Chromium build')) return;
  const srv = await fixtureServer('a11yGate.fold.html');
  const empty = writeBaseline('no-rows.md', [
    '| Rule | WCAG SC | Viewport | Measured | Source | Route | Owner |',
    '|------|---------|----------|----------|--------|-------|-------|',
    '',
  ].join('\n'));
  try {
    const scoped = await runGate({
      A11Y_AUDIT_URL: `${srv.url}a11yGate.fold.html`,
      A11Y_AUDIT_CDP_PORT: '9600',
      A11Y_REQUIRED_CONTROLS: '',
      A11Y_AUDIT_VIEWPORTS: '390x844',
      A11Y_AUDIT_TARGETS: 'ghost-hint@1280x800=p[data-testid="no-such-surface"],live-hint@390x844=[data-testid="fold-hint"]',
      A11Y_AUDIT_BASELINE: empty,
    });
    // The keyboard hint is wide-layout markup. Demanding it at a phone width would fail every mobile run
    // for a reason that has nothing to do with accessibility, which is how a gate gets muted.
    assert.doesNotMatch(scoped.out, /ghost-hint/, `a target scoped elsewhere must not be demanded:\n${scoped.out}`);
    assert.match(scoped.out, /graded from pixels for a named surface/, `the in-scope target must be graded:\n${scoped.out}`);
  } finally {
    srv.close();
  }
});

test('a project-wide suppression waives nothing', async (t) => {
  if (!requireBrowser(t, 'the a11y gate needs a Chromium build')) return;
  const srv = await fixtureServer('a11yGate.violation.html');
  try {
    const { status, out } = await runGate({
      A11Y_AUDIT_URL: `${srv.url}feed`,
      A11Y_AUDIT_CDP_PORT: '9604',
      A11Y_REQUIRED_CONTROLS: '',
      A11Y_AUDIT_VIEWPORTS: '480x320',
      A11Y_AUDIT_TARGETS: '',
      A11Y_AUDIT_BASELINE: writeBaseline('wild.md', waivedRow('*')),
    });
    assert.equal(status, 2, `a '*' route is a suppression, not a waiver, got ${status}:\n${out}`);
    assert.match(
      out,
      // Not `/project-wide|not a waiver/`: the report always prints "this is a measurement, not a
      // waiver" for a passing measurement, so that alternation matched every run and proved nothing.
      // This must name the suppression the record tried to introduce.
      /project-wide/,
      `the run must say why it refused the row rather than only failing:\n${out}`,
    );
  } finally {
    srv.close();
  }
});

test('a waiver cannot travel between routes or between viewports', async (t) => {
  if (!requireBrowser(t, 'the a11y gate needs a Chromium build')) return;
  const srv = await fixtureServer('a11yGate.violation.html');
  try {
    const otherRoute = await runGate({
      A11Y_AUDIT_URL: `${srv.url}feed`,
      A11Y_AUDIT_CDP_PORT: '9608',
      A11Y_REQUIRED_CONTROLS: '',
      A11Y_AUDIT_VIEWPORTS: '480x320',
      A11Y_AUDIT_TARGETS: '',
      A11Y_AUDIT_BASELINE: writeBaseline('other-route.md', waivedRow('/saved')),
    });
    assert.equal(otherRoute.status, 2, `a row scoped to /saved must not waive /feed:\n${otherRoute.out}`);

    const otherViewport = await runGate({
      A11Y_AUDIT_URL: `${srv.url}feed`,
      A11Y_AUDIT_CDP_PORT: '9612',
      A11Y_REQUIRED_CONTROLS: '',
      A11Y_AUDIT_VIEWPORTS: '480x320',
      A11Y_AUDIT_TARGETS: '',
      A11Y_AUDIT_BASELINE: writeBaseline('other-vp.md', waivedRow('/feed', '1280x800')),
    });
    assert.equal(
      otherViewport.status,
      2,
      `a row measured at 1280x800 must not waive 480x320, where the layout differs:\n${otherViewport.out}`,
    );
  } finally {
    srv.close();
  }
});

test('a baseline row whose finding has gone is reported as stale', async (t) => {
  if (!requireBrowser(t, 'the a11y gate needs a Chromium build')) return;
  const srv = await fixtureServer('a11yGate.clean.html');
  try {
    const { status, out } = await runGate({
      A11Y_AUDIT_URL: `${srv.url}feed`,
      A11Y_AUDIT_CDP_PORT: '9616',
      A11Y_REQUIRED_CONTROLS: '',
      A11Y_AUDIT_VIEWPORTS: '480x320',
      A11Y_AUDIT_TARGETS: '',
      A11Y_AUDIT_BASELINE: writeBaseline('stale.md', waivedRow('/feed')),
    });
    assert.equal(status, 0, `a stale row is a tidying signal, not a failure, got ${status}:\n${out}`);
    assert.match(
      out,
      /stale/,
      `a waiver for a finding that no longer exists must be named so it gets deleted:\n${out}`,
    );
  } finally {
    srv.close();
  }
});

test('the shipped baseline parses, stays route-scoped, and owns every row', () => {
  // Task 1's verification, asserted through the parser the gate actually uses rather than a second regex
  // over the same markdown. A record the gate cannot read waives nothing, which is red CI, not a waiver.
  const shipped = path.join(REPO, 'specs', 'verifications', 'A11Y_BASELINE.md');
  assert.ok(fs.existsSync(shipped), 'e05s02 ships specs/verifications/A11Y_BASELINE.md');
  const body = fs.readFileSync(shipped, 'utf-8');
  assert.match(body, /1\.4\.4/, 'the baseline must record the SC 1.4.4 history the planning run found');
  // e06s03 removed `maximum-scale` / `user-scalable=no`, so axe stopped reporting `meta-viewport`, so the
  // gate printed `stale baseline row: meta-viewport ... delete the row`, so the waiver went away. It must
  // not come back as a row: a scaling suppression is a defect to fix, and SC 1.4.4 is now graded by the
  // zoom arm's measurement (below), not by a permission to ship the suppression.
  assert.doesNotMatch(
    body,
    /^\| \d+ \| `meta-viewport`/m,
    'no waiver row may suppress reader zoom; the record keeps 1.4.4 as a measured-and-passing row instead',
  );
  assert.match(body, /setPageScaleFactor/, 'the 200% measurement and the primitive behind it are recorded');
  // SC 1.4.3 is recorded in prose, not as a waiver: both contrast findings the record used to carry are
  // fixed (the flagship hint's /70 wash and the muted-video chip), and the rows left when the gate printed
  // the stale-row warning for each. If contrast breaks again the row comes back with an owner.
  assert.match(body, /1\.4\.3/, 'the baseline must record the SC 1.4.3 contrast history');
  assert.doesNotMatch(
    body,
    /^\| \d+ \| `color-contrast`/m,
    'no contrast finding is waived any more; a row here means a violation came back and was waived instead of fixed',
  );

  const parsed = parseBaseline(body);
  assert.deepEqual(parsed.problems, [], 'every row in the shipped record must be readable by the gate');

  // The rule ids the live gate reports as *findings* against a snapshot-seeded server. If the gate starts
  // reporting one this list does not name, this fails and the record gets a row with a named owner.
  //
  // `target-size` left this list when e06s02 landed, and not because the rule stopped being checked: the
  // run prints `measured and passing: target-size — 83 node(s) met the threshold`, so there is no finding
  // to waive. Keeping the row would have been the exact failure the gate warns about — `stale baseline row
  // ... delete the row` — because a waiver outliving its finding is how a fixed defect starts passing by
  // paperwork again. The 44px floor this epic added is enforced by `hit-area`, whose findings are graded
  // from pixels and have no waiver row: the two floors are green on the served feed at both viewports.
  const live = ['aria-required-children', 'nested-interactive'];
  const rows = parsed.rows;
  assert.ok(rows.length >= live.length, `the record has ${rows.length} rows; the gate reports ${live.length} rule ids`);
  for (const rule of live) {
    assert.ok(rows.some((r) => r.rule === rule), `the baseline must account for ${rule}`);
  }
  for (const row of rows) {
    assert.equal(row.route, '/feed', `a row must waive the route it was measured on, not ${row.route}`);
    assert.ok(/e0\d/.test(row.owner), `every row names an owning epic: ${row.rule}`);
    assert.match(row.sc, /^\d+\.\d+\.\d+$/, `every row names a WCAG success criterion: ${row.rule}`);
    assert.ok(row.measured.length > 0 && row.source.length > 0, `a row records a value and a source: ${row.rule}`);
  }
});


test('the local preflight and CI both run the gate', () => {
  // Acceptance 5 and the CI half of task 2. A gate nobody invokes is not a gate.
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO, 'package.json'), 'utf-8')) as {
    scripts: Record<string, string>;
  };
  assert.match(pkg.scripts['a11y:audit'] ?? '', /a11y-audit\.sh/, 'a11y:audit must invoke the gate');
  assert.match(pkg.scripts.check ?? '', /scripts\/check\.sh/, 'npm run check must boot its own server via scripts/check.sh');
  const checkScript = fs.readFileSync(path.join(REPO, 'scripts', 'check.sh'), 'utf-8');
  assert.match(checkScript, /npm run a11y:audit/, 'check.sh must include the gate');
  assert.match(checkScript, /tsx server\.ts/, 'check.sh must boot the server it audits');

  const ci = fs.readFileSync(path.join(REPO, '.github', 'workflows', 'ci.yml'), 'utf-8');
  const lines = ci.split('\n');
  const at = lines.findIndex((l) => l.includes('name: Accessibility audit'));
  assert.ok(at >= 0, 'CI names an accessibility step');
  const step = lines.slice(at, at + 30).join('\n');
  assert.match(step, /npm run a11y:audit/, 'CI must run the gate');
  assert.doesNotMatch(step, /continue-on-error:\s*true/, 'the accessibility step must not be advisory');
  // Exit 1 is not green. The gate is invoked through a captured code, never `|| true` on the gate itself.
  assert.match(step, /npm run a11y:audit \|\| rc=\$\?/, 'the step must capture the gate exit code');
  assert.match(step, /exit "\$\{rc\}"/, 'the step must re-exit with the gate code, including 1');
  assert.doesNotMatch(step, /npm run a11y:audit.*\|\| true/, 'the gate must not swallow its own exit code');
  // And the server it audits: a job that goes green because the page never loaded is the e04 smoke failure.
  assert.match(step, /exit 1/, 'a server that never answers must fail the step, not skip it');
});

test('a contrast waiver covers the ratio it records, not every future violation', async (t) => {
  // Acceptance 4, and the sharp edge of keying rows by rule id. Rule-level keying is what keeps
  // server-driven deck drift from turning CI red, but on its own it would waive a second, worse
  // violation added tomorrow — the gate would go green on the exact change this story asks it to catch.
  // So a row whose Measured cell carries a ratio waives that ratio and nothing else.
  if (!requireBrowser(t, 'the a11y gate needs a Chromium build')) return;
  const srv = await fixtureServer('a11yGate.violation.html');
  try {
    const ratioRow = (ratio: string) => [
      '| Rule | WCAG SC | Viewport | Measured | Source | Route | Owner |',
      '|------|---------|----------|----------|--------|-------|-------|',
      `| color-contrast | 1.4.3 | 480x320 | ${ratio}:1 — the recorded defect | tests/fixtures/a11yGate.violation.html:1 | /feed | e06 |`,
      '',
    ].join('\n');

    // Waiving the flagship's number must not cover this fixture's different number.
    const flagship = await runGate({
      A11Y_AUDIT_URL: `${srv.url}feed`,
      A11Y_AUDIT_CDP_PORT: '9620',
      A11Y_REQUIRED_CONTROLS: '',
      A11Y_AUDIT_VIEWPORTS: '480x320',
      A11Y_AUDIT_TARGETS: '',
      A11Y_AUDIT_BASELINE: writeBaseline('flagship-ratio.md', ratioRow('3.02')),
    });
    assert.equal(
      flagship.status,
      2,
      `a row recording 3.02:1 must not waive a node measured at another ratio:\n${flagship.out.slice(-700)}`,
    );
    assert.match(flagship.out, /color-contrast/, 'the report must name the unwaived rule');
    assert.match(
      flagship.out,
      /NOT waived/,
      `the report must say why a 3.02:1 row cannot carry a ${VIOLATION_RATIO}:1 node:\n${flagship.out.slice(-700)}`,
    );

    // The same page against a row recording the ratio actually measured: green, and visibly waived.
    const exact = await runGate({
      A11Y_AUDIT_URL: `${srv.url}feed`,
      A11Y_AUDIT_CDP_PORT: '9624',
      A11Y_REQUIRED_CONTROLS: '',
      A11Y_AUDIT_VIEWPORTS: '480x320',
      A11Y_AUDIT_TARGETS: '',
      A11Y_AUDIT_BASELINE: writeBaseline('exact-ratio.md', ratioRow(VIOLATION_RATIO)),
    });
    assert.equal(exact.status, 0, `the recorded ratio should waive its own defect:\n${exact.out.slice(-700)}`);
    assert.match(exact.out, /finding waived by the baseline/, 'the waiver must still be announced');
  } finally {
    srv.close();
  }
});

// The gate refuses to grade a browser it did not launch, which is right — but that refusal used to be
// triggered by the gate's own history. run-story-verify.sh cuts a verify off with `timeout`, Chromium is
// spawned `detached`, and nothing reaped it, so a killed run left a browser answering on its CDP port.
// Every later a11y run then failed to measure, for a reason no longer present in the code under test.
// Story-verify's budget for browser gates is the other half of the fix; this is the half that must hold
// whatever the budget is: being killed is not a way to leave a browser behind.
test('a harness killed by a signal releases its CDP port', async (t) => {
  if (!requireBrowser(t, 'killing a browser harness cannot be tested without a browser')) return;
  const port = 9700;
  const answering = async (): Promise<boolean> =>
    new Promise((resolve) => {
      const socket = net.connect(port, '127.0.0.1');
      const done = (value: boolean): void => {
        socket.destroy();
        resolve(value);
      };
      socket.once('connect', () => done(true));
      socket.once('error', () => done(false));
      socket.setTimeout(500, () => done(false));
    });

  const harness = spawn(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `import { launchHeadlessChrome } from ${JSON.stringify(
        path.join(REPO, 'scripts', 'lib', 'headless-browser.mjs'),
      )};
       const handle = launchHeadlessChrome(${port});
       console.log(handle.child.pid);
       setInterval(() => {}, 1000);`,
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  );

  // Poll for the browser to come up rather than sleeping a fixed amount: the assertion below is only
  // meaningful once the port proves a launch happened.
  let launched = false;
  for (let attempt = 0; attempt < 40 && !launched; attempt += 1) {
    launched = await answering();
    if (!launched) await new Promise((resolve) => setTimeout(resolve, 250));
  }
  assert.ok(launched, `the harness should have a browser answering on port ${port}`);

  harness.kill('SIGTERM');
  await new Promise((resolve) => harness.once('exit', resolve));

  let released = false;
  for (let attempt = 0; attempt < 40 && !released; attempt += 1) {
    released = !(await answering());
    if (!released) await new Promise((resolve) => setTimeout(resolve, 250));
  }
  assert.ok(
    released,
    `a SIGTERM'd harness left Chromium on port ${port}; the next run will report "a browser we did not launch"`,
  );
});

// A 1x1 PNG, so the poster route answers with bytes a browser decodes successfully. Without interception the
// image therefore *loads*, the fallback stays hidden, and the run has to say so.
const ONE_PIXEL_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

test('image interception is what puts the media fallback on screen, and the gate counts it', async (t) => {
  // e06s01 acceptance 1 and 3. Obligation 2 has never been graded on the media fallback because no run
  // reaches it: all 106 cards in data/contentPool.json carry an imageUrl, so the degraded state does not
  // occur on a fresh snapshot, and server/mediaFailureLog.ts exists to *repair* dead media rather than
  // display it. CDP request interception is what reaches it without touching app code or hand-editing data/.
  //
  // Both directions are pinned, because a mechanism that is always "on" cannot be told apart from one that
  // works. With the switch on: the abort counter is positive, the copy anchor resolves, and the surface is
  // graded. With it off: the image loads, the fallback node exists but stays hidden, and the run must come
  // back non-zero naming that reason — the third reason in reportRequiredSurfaces, and the one this story
  // introduces a surface for. A silently skipped fallback would otherwise read as a pass forever.
  if (!requireBrowser(t, 'the a11y gate needs a Chromium build')) return;
  const srv = await fixtureServer('a11yGate.imageFallback.html', {
    '/api/proxy-image': { contentType: 'image/png', body: ONE_PIXEL_PNG, base64: true },
  });
  // `+noimg` puts the surface in the degraded pass. Without it, killing images for one surface changes the
  // page every other surface is graded on: on the live app the intercepted pass stopped advancing the deck
  // and mobile-summary — a surface protected since e05 — went ungraded.
  const targets = 'fallback@390x844+noimg=text:Media Unavailable,caption@390x844=text:Poster for this topic';
  try {
    const intercepted = await runGate({
      A11Y_AUDIT_URL: `${srv.url}`,
      A11Y_AUDIT_CDP_PORT: '9660',
      A11Y_REQUIRED_CONTROLS: '',
      A11Y_AUDIT_VIEWPORTS: '390x844',
      A11Y_AUDIT_TARGETS: targets,
      A11Y_AUDIT_FAIL_IMAGE_URLS: 'proxy-image',
    });
    assert.match(intercepted.out, /image interception: 1 aborted/,
      `the counter is the run's total, so it must be read after the lazy request, not at navigation:\n${intercepted.out}`);
    assert.match(intercepted.out, /caption on screen/,
      `the ordinary surface is still graded while a degraded pass exists:\n${intercepted.out}`);
    assert.match(intercepted.out, /fallback on screen/,
      `an aborted image should render the fallback copy the anchor asks for:\n${intercepted.out}`);
    assert.equal(intercepted.status, 0,
      `the fixture's fallback ink clears AA, so a reached fallback must pass:\n${intercepted.out}`);

    const untouched = await runGate({
      A11Y_AUDIT_URL: `${srv.url}`,
      A11Y_AUDIT_CDP_PORT: '9664',
      A11Y_REQUIRED_CONTROLS: '',
      A11Y_AUDIT_VIEWPORTS: '390x844',
      A11Y_AUDIT_TARGETS: targets,
      A11Y_AUDIT_FAIL_IMAGE_URLS: '',
    });
    assert.notEqual(untouched.status, 0,
      `a surface that only exists behind interception cannot be promised and skipped:\n${untouched.out}`);
    assert.match(untouched.out, /required surface not graded: fallback[^\n]*did not enable interception/,
      `the report must name the switch the operator forgot, not blame the markup:\n${untouched.out}`);
    assert.match(untouched.out, /caption on screen/,
      `the switch being off must not stop the ordinary pass grading its own surface:\n${untouched.out}`);
    assert.doesNotMatch(untouched.out, /image interception: [1-9]/,
      `a run without the switch must kill nothing:\n${untouched.out}`);
  } finally {
    srv.close();
  }
});

test('two copy-anchored surfaces in one viewport are both graded', async (t) => {
  // ANCHOR_BY_TEXT tags the element it matched with `data-a11y-anchor="<label>"` and clears every existing
  // `data-a11y-anchor` first, which makes the attribute a single slot: resolving the second copy anchor in
  // the same viewport wipes the tag the first one is addressed by, and the gate then reports the first
  // surface as copy that "no text on this page carried". This is not hypothetical — registering
  // media-fallback@390x844 next to mobile-summary@390x844 did exactly that on the live app, and the run
  // that proved it is in specs/epics/e06-legible-text-and-targets/e06s01-legible-grounds.md.
  if (!requireBrowser(t, 'the a11y gate needs a Chromium build')) return;
  const srv = await fixtureServer('a11yGate.imageFallback.html', {
    '/api/proxy-image': { contentType: 'image/png', body: ONE_PIXEL_PNG, base64: true },
  });
  try {
    const { status, out } = await runGate({
      A11Y_AUDIT_URL: srv.url,
      A11Y_AUDIT_CDP_PORT: '9684',
      A11Y_REQUIRED_CONTROLS: '',
      A11Y_AUDIT_VIEWPORTS: '390x844',
      // Two surfaces whose copy is on screen for the whole run: this test is about two anchors living in
      // one viewport, not about reaching a state no gesture reaches, so it stays out of the degraded pass.
      A11Y_AUDIT_TARGETS: 'byline@390x844=text:Image credit,caption@390x844=text:Poster for this topic',
    });
    assert.match(out, /byline on screen/, `the first copy anchor must survive the second:\n${out}`);
    assert.match(out, /caption on screen/, `the second copy anchor must resolve:\n${out}`);
    // Presence is not the whole ask. Each named surface must be *measured*, and a cleared tag makes the
    // oracle report the node as absent, which the runner skips without a word: the run would look clean
    // while grading the contrast of exactly one of the two surfaces it promised.
    assert.match(out, /named surface: \[data-a11y-anchor='byline'\] measured/,
      `the first surface's ink must be measured, not skipped:\n${out}`);
    assert.match(out, /named surface: \[data-a11y-anchor='caption'\] measured/,
      `the second surface's ink must be measured, not skipped:\n${out}`);
    assert.doesNotMatch(out, /required surface not graded/,
      `neither promised surface may be reported missing:\n${out}`);
    assert.equal(status, 0, `both surfaces are on screen and clear AA:\n${out}`);
  } finally {
    srv.close();
  }
});

// story: e06s02 task 4 — the frozen control set. The declared controls are promised on the *pinned*
// card, so the check deep-links to it, reads the hit-area probe, and demands an exact-label row for
// every declaration. The fixture server answers the deep link with the fixture document, so the button
// is simply the control the declaration names.
test('a declared control the pinned page carries is measured, and the run says so', async (t) => {
  if (!requireBrowser(t, 'the a11y gate needs a Chromium build')) return;
  const srv = await fixtureServer('a11yGate.requiredControl.html');
  try {
    const { status, out } = await runGate({
      A11Y_AUDIT_URL: srv.url,
      A11Y_AUDIT_CDP_PORT: '9540',
      A11Y_AUDIT_TARGETS: '',
      A11Y_REQUIRED_CONTROLS: 'Save this topic',
      A11Y_AUDIT_FALLBACK_CARD: 'fixture-card',
      // The fixture has no deck to wait for; one second bounds the wait instead of the 8s default.
      A11Y_AUDIT_DECK_TIMEOUT: '1000',
      A11Y_AUDIT_VIEWPORTS: '390x844',
      // Same fixture bound as the deck wait: a static fixture has no media/deck load to poll for.
      A11Y_AUDIT_REQUIRED_WAIT_MS: '1000',
    });
    assert.equal(status, 0, `expected exit 0 for a control the page carries, got ${status}:\n${out}`);
    assert.match(out, /Save this topic measured/, 'the report must name the control it measured');
    assert.match(out, /required controls: 1 declared, 1 present/,
      'the summary count is the line the story verify greps');
  } finally {
    srv.close();
  }
});

test('a control one character off its label fails the run — the match is exact', async (t) => {
  // The near miss is the whole point: a substring or fuzzy match would pass `Save this topics` against
  // a page carrying `Save this topic`, and the frozen set would promise controls no one verified.
  if (!requireBrowser(t, 'the a11y gate needs a Chromium build')) return;
  const srv = await fixtureServer('a11yGate.requiredControl.html');
  try {
    const { status, out } = await runGate({
      A11Y_AUDIT_URL: srv.url,
      A11Y_AUDIT_CDP_PORT: '9544',
      A11Y_AUDIT_TARGETS: '',
      A11Y_REQUIRED_CONTROLS: 'Save this topics',
      A11Y_AUDIT_FALLBACK_CARD: 'fixture-card',
      A11Y_AUDIT_DECK_TIMEOUT: '1000',
      A11Y_AUDIT_VIEWPORTS: '390x844',
      // Same fixture bound as the deck wait: a static fixture has no media/deck load to poll for.
      A11Y_AUDIT_REQUIRED_WAIT_MS: '1000',
    });
    assert.equal(status, 1, `a control that is not there cannot report clean:\n${out}`);
    assert.match(out, /required control not measured: Save this topics/,
      `the run must name the control it could not measure:\n${out}`);
    assert.doesNotMatch(out, /Save this topic measured/,
      'the near miss must not be reported as the control it resembles');
  } finally {
    srv.close();
  }
});

test('controls declared with no card pinned fail loudly instead of checking a random deck', async (t) => {
  // The control set is frozen against one pinned card. Checking it against whatever deck the feed
  // happens to serve would make the promise random, so a declaration without a pinned card is a
  // harness failure, never a quiet skip.
  if (!requireBrowser(t, 'the a11y gate needs a Chromium build')) return;
  const srv = await fixtureServer('a11yGate.requiredControl.html');
  try {
    const { status, out } = await runGate({
      A11Y_AUDIT_URL: srv.url,
      A11Y_AUDIT_CDP_PORT: '9548',
      A11Y_AUDIT_TARGETS: '',
      A11Y_REQUIRED_CONTROLS: 'Save this topic',
      // Explicit empty overrides the script's default pinned card.
      A11Y_AUDIT_FALLBACK_CARD: '',
      A11Y_AUDIT_DECK_TIMEOUT: '1000',
      A11Y_AUDIT_VIEWPORTS: '390x844',
      // Same fixture bound as the deck wait: a static fixture has no media/deck load to poll for.
      A11Y_AUDIT_REQUIRED_WAIT_MS: '1000',
    });
    assert.equal(status, 1, `a declaration with no pinned card is a harness failure:\n${out}`);
    assert.match(out, /A11Y_REQUIRED_CONTROLS/,
      `the failure must name the declaration that cannot be honoured:\n${out}`);
  } finally {
    srv.close();
  }
});
