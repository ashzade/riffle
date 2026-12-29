// Unit tests for the pure half of the a11y gate: target declarations and violation shaping. These run in
// milliseconds with no browser, which is the only reason they exist as a separate file — the same
// behaviours used to be reachable only by booting Chromium and driving a real deck.
// story: e05s02 — see specs/bugs/BUG-2026-12-01T16-15-00Z__the-flagship-target-is-a-class-string-e06-is-paid-to-change.md
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  collectContrastTargets,
  contrastViolation,
  degradedTargetUrl,
  parseRequiredControls,
  parseTargetSpecs,
  seenSelectors,
} from '../scripts/lib/a11y-surface.mjs';
import { AUDIT_STATE_MUTATING_PATHS, stateMutatingPatterns } from '../scripts/lib/a11y-instrument.mjs';

// The pure half of the gate, tested without a browser. These four functions used to live inside the page
// driver, so every one of these behaviours — including the copy anchor that BUG-2026-12-01T16-15-00Z is
// about — could only be proved by booting Chromium and driving a real deck.

test('a declared target carries the viewport it was scoped to, or none', () => {
  const specs = parseTargetSpecs(
    ['wide@1280x800=text:flip cards', 'both=[data-testid="card_deck_container"]', 'malformed', 'x@=y'],
    '1280x800',
  );
  assert.equal(specs.length, 2, 'a spec with no value, and one scoped to another viewport, are both dropped');
  assert.deepEqual(specs[0], { label: 'wide', selector: null, copy: 'flip cards', degraded: false });
  assert.deepEqual(specs[1], { label: 'both', selector: '[data-testid="card_deck_container"]', degraded: false });
});

test('a `+noimg` scope puts the surface in the pass where images are killed', () => {
  // The degraded pass is the only place the media fallback exists, and it is the only pass where killing
  // requests is honest: an intercepted run changes the deck every ordinary surface is graded on.
  const [row] = parseTargetSpecs(['media-fallback@390x844+noimg=text:Media Unavailable'], '390x844');
  assert.equal(row.label, 'media-fallback', 'the token is not part of the label');
  assert.equal(row.degraded, true);
  assert.equal(parseTargetSpecs(['x@390x844=text:a'], '390x844')[0].degraded, false,
    'no token means the ordinary pass');
  // A token nobody implemented is a typo, and grading it in the ordinary pass would report a surface
  // absent from a page that was never supposed to show it.
  assert.deepEqual(parseTargetSpecs(['x@390x844+weird=text:a'], '390x844'), []);
  assert.deepEqual(parseTargetSpecs(['x@1280x800+noimg=text:a'], '390x844'), [],
    'the viewport still has to match');
});

test('the same declaration resolves differently by viewport, because the markup does', () => {
  // The flagship hint is wide-layout JSX: SummaryCard returns a different tree on a phone. An unscoped
  // anchor made the mobile run grade a node the product never renders there and report it absent.
  const phone = parseTargetSpecs(['flagship-hint@1280x800=text:flip cards'], '390x844');
  assert.deepEqual(phone, [], 'a 1280x800 target must not be demanded of a phone run');
  assert.equal(parseTargetSpecs(['flagship-hint@1280x800=text:flip cards'], '1280x800').length, 1);
});

test('a copy anchor is addressed by words, so recolouring the surface cannot hide it', () => {
  // BUG-2026-12-01T16-15-00Z: the flagship target used to be `.tracking-[0.06em].text-[11px].text-[#5B6B61]`.
  // e06 obligation 2 exists to repaint that class, and the gate would have reported the surface absent on
  // the commit that fixed the defect it was there to catch.
  const [target] = parseTargetSpecs(['flagship-hint=.card_hint_copy'], '1280x800');
  assert.equal(target.selector, '.card_hint_copy', 'without the text: prefix the value stays a selector');
  const [anchored] = parseTargetSpecs(['flagship-hint=text:flip cards'], '1280x800');
  assert.equal(anchored.copy, 'flip cards');
  assert.equal(anchored.selector, null, 'a copy anchor has no class-string handle to go stale');
});

test('a surface seen on either snapshot counts as met', () => {
  // The deck virtualises: a slide the drive passed through can be unmounted by the final snapshot, and
  // reporting that as never-graded would be a false alarm about the run, not about the page.
  const selectors = seenSelectors([
    { label: 'landing-only', selector: '.a', seen: true },
    { label: 'passed-through', selector: '.b', seen: true },
    { label: 'never', selector: '.c', seen: false },
  ]);
  assert.deepEqual(selectors, ['.a', '.b']);
});

test('contrast targets are deduped across the two scans', () => {
  const { wanted } = collectContrastTargets(
    { unresolvedContrast: [{ target: '.x' }, { target: '.y' }] },
    { unresolvedContrast: [{ target: '.x' }] },
    [],
    [],
  );
  assert.deepEqual([...wanted.keys()], ['.x', '.y'], 'one node graded twice is one finding');
});

test('a measured node becomes a violation that keeps its own floor', () => {
  // The floor travels with the ratio: a 3:1 non-text obligation and a 4.5:1 text obligation are different
  // WCAG success criteria, and the baseline row waives the number it recorded, not the rule id.
  const violation = contrastViolation([
    { target: '.chip', ratio: 1.5, floor: 4.5, ink: '#ffffff', ground: '#d3d3d4', inkPixels: 126, source: 'axe-incomplete' },
    { target: '.hint', ratio: 3.02, floor: 3, ink: '#5b6b61', ground: '#f7f5ee', inkPixels: 40, source: 'named-target' },
  ]);
  assert.equal(violation.id, 'color-contrast');
  assert.match(violation.nodes[0].detail, /measured 1\.50:1 \(floor 4\.5:1\)/);
  assert.match(violation.nodes[0].detail, /axe could not resolve this background/);
  assert.match(violation.nodes[1].detail, /named surfaces from pixels/);
});

test('the degraded pass is pinned to one card, and only when a card is named', () => {
  const id = 'd20bc931ea12bac18584ea318b50836c8034585f1583ec1baafb46922e217f9a';
  assert.equal(degradedTargetUrl('http://127.0.0.1:5/x/feed', id), `http://127.0.0.1:5/x/feed?t=${id}&c=0`);
  // No card named, no pin: the traversal behaviour is what an operator who has not pinned one should get.
  assert.equal(degradedTargetUrl('http://127.0.0.1:5/x/feed', ''), null);
  // The pin must not inherit the feed's query string, or the deep link would carry a stale card id too.
  assert.equal(degradedTargetUrl('http://127.0.0.1:5/x/feed?t=other&c=3', id),
    `http://127.0.0.1:5/x/feed?t=${id}&c=0`);
});

test('the degraded pass cannot rewrite the feed it is grading', () => {
  // Killing a poster makes the viewer report the failure, and the server answers that report by persisting
  // the asset as broken and re-resolving the card. Measured before this guard: every `bash
  // scripts/a11y-audit.sh` rewrote data/contentPool.json and data/mediaFailures.json, so the run after it
  // graded a feed the previous run had edited — and the card the degraded pass pins could stop being the
  // card it meant to measure, which is where the intermittent "required surface not graded" came from.
  assert.ok(AUDIT_STATE_MUTATING_PATHS.includes('/api/media/failure'),
    'the failure-reporting endpoint is the write the gate must not perform');
  const types = new Set(stateMutatingPatterns().map((p) => p.resourceType));
  // The image pattern the same pass installs cannot match this request; a fetch() POST is `Fetch` and an
  // XMLHttpRequest is `XHR`, so both classes have to be paused or the guard never fires.
  assert.deepEqual([...types].sort(), ['Fetch', 'XHR']);
  for (const pattern of stateMutatingPatterns()) {
    assert.ok(pattern.urlPattern.startsWith('*'), 'CDP urlPattern needs the leading wildcard to match a path');
  }
});

// story: e06s02 task 4 — the declared control set is a frozen promise about the pinned card page,
// parsed here so the browser-backed tests only have to prove the wiring. Entries are exact probe
// labels, optionally scoped `name@WxH` — the arrow glyphs differ per viewport ("Skip to the next
// topic" vs "Skip to the next topic (↓)"), so one cross-viewport declaration would demand a label
// the product never renders at the other size.
test('a declared control is demanded at every viewport it is not scoped away from', () => {
  const both = parseRequiredControls(['Save this topic on this device'], '390x844');
  assert.deepEqual(both, [{ label: 'Save this topic on this device', labels: ['Save this topic on this device'] }]);
  assert.deepEqual(parseRequiredControls(['Save this topic on this device'], '1280x800'), both,
    'an unscoped control is promised at both audited viewports');
  const arrows = ['Skip to the next topic@390x844', 'Skip to the next topic (↓)@1280x800'];
  assert.deepEqual(parseRequiredControls(arrows, '390x844'), [{ label: 'Skip to the next topic', labels: ['Skip to the next topic'] }],
    'the phone glyph is demanded of the phone run');
  assert.deepEqual(parseRequiredControls(arrows, '1280x800'), [{ label: 'Skip to the next topic (↓)', labels: ['Skip to the next topic (↓)'] }],
    'the wide glyph is demanded of the wide run');
});

test('a required control may declare exact-label alternates with ;', () => {
  // The pinned hook slide renders `mediaCaption || title`; NarrativeHookCard
  // backfills the caption from a fact card sharing the lead image, so one
  // control is measured under either exact label depending on pool state.
  // `;` separates alternates because commas separate controls and the lead
  // caption itself contains a comma.
  const parsed = parseRequiredControls(
    ['View full uncropped image: The Voynich Manuscript;View full uncropped image: A page from the mysterious Voynich manuscript , which is undeciphered to this day.'],
    '1280x800');
  assert.equal(parsed.length, 1, 'alternates are one control, not two demands');
  assert.equal(parsed[0].label, 'View full uncropped image: The Voynich Manuscript');
  assert.deepEqual(parsed[0].labels, [
    'View full uncropped image: The Voynich Manuscript',
    'View full uncropped image: A page from the mysterious Voynich manuscript , which is undeciphered to this day.',
  ]);
  assert.deepEqual(parseRequiredControls(['Save;;Details'], '390x844')[0].labels, ['Save', 'Details'],
    'empty alternates are dropped, never guessed');
  assert.deepEqual(parseRequiredControls([';'], '390x844'), [], 'an alternation of nothing demands nothing');
});

// story: t_ae9ef923 — the default declaration must describe controls the shipped card renders.
// Commit 91753466 replaced the "Slide N of M" dot tablist with a non-operable FooterProgressHairline,
// so those labels can never appear in a probe row; declaring them kept the gate red on every run.
test('the default required controls name only controls the shipped card renders', () => {
  const script = readFileSync(new URL('../scripts/a11y-audit.sh', import.meta.url), 'utf8');
  const decl = script.match(/A11Y_DEFAULT_REQUIRED_CONTROLS='([^']*)'/)?.[1] ?? '';
  assert.ok(decl, 'the default declaration must exist');
  assert.doesNotMatch(decl, /Slide \d+ of \d+/, 'the dot tablist was removed in 91753466');
  assert.match(decl, /View full uncropped image: The Voynich Manuscript;View full uncropped image: A page from the mysterious Voynich manuscript , which is undeciphered to this day\./,
    'the pinned-card media control stays declared, with both exact labels it renders under');
});

test('a malformed control declaration is dropped, never guessed', () => {
  // A scope that lost its viewport or its name would demand the control everywhere or nowhere — the
  // opposite of the promise — so the entry is dropped the way parseTargetSpecs drops `label@=value`.
  assert.deepEqual(parseRequiredControls(['', '@390x844', 'Save@hello', 'Save@'], '390x844'), []);
  assert.deepEqual(parseRequiredControls([], '390x844'), [], 'an explicit empty declaration demands nothing');
});
