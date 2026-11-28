// story: e01s02
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

// e01s02: functional text meets the detector's 11px legibility floor.
//
// Three call sites rendered content-bearing labels below the floor, at two different sizes, and one
// of them (the dispute label) rendered the *same datum* at 11px on a neighbouring card. The defect
// is therefore two things: a sub-floor size, and a shared piece of UI with no shared definition. A
// test that only checks "no 10px in src/components/cards" would have gone green the moment someone
// renamed the size and left the divergence in place, so both halves are asserted here.
//
// 9.5px labels in IntroCard's fan are deliberately out of scope: they are e01s03's occlusion
// finding, and folding them in here would take a legibility fix and a layout fix into one commit.
const REPO = path.resolve('.');
const CARDS = path.join(REPO, 'src', 'components', 'cards');

const read = (rel: string): string => fs.readFileSync(path.join(REPO, rel), 'utf-8');

const cardFiles = fs
  .readdirSync(CARDS)
  .filter((f) => f.endsWith('.tsx'))
  .map((f) => `src/components/cards/${f}`);

test('no card renders a functional label below the 11px floor', () => {
  // text-[10px] (the dispute pill on two cards) and text-[10.5px] with an sm: override that only
  // reaches 11px on desktop — so the primary device, 390px, got the sub-floor size.
  const SUB_FLOOR = /text-\[(?:[0-9]|10(?:\.\d)?)px\]/;
  const offenders: string[] = [];
  for (const file of cardFiles) {
    read(file)
      .split('\n')
      .forEach((line, i) => {
        if (SUB_FLOOR.test(line)) offenders.push(`${file}:${i + 1}  ${line.trim().slice(0, 90)}`);
      });
  }
  assert.deepEqual(offenders, [], `functional text below 11px:\n${offenders.join('\n')}`);
});

test('the dispute label has one definition, not three copies of a class string', () => {
  // The same topic.disputeLabel rendered as a bordered 10px pill on NarrativeHookCard and
  // StatementTwistCard and as a bare 11px text run on SummaryCard. Two sizes and two treatments for
  // one datum on adjacent cards inside one deck is the inconsistency this story exists to remove, and
  // copying a class string to a fourth card would reproduce it. So: one module defines it, and every
  // card that shows the label goes through that module.
  const SHARED = 'src/components/DisputeLabel.tsx';
  assert.ok(fs.existsSync(path.join(REPO, SHARED)), `${SHARED} must exist — the label needs one home`);
  const shared = read(SHARED);

  // The cards that *consume* the label. The shared module mentions the datum in its own prose, so
  // exclude it here rather than demanding it import itself.
  const users = cardFiles.filter(
    (f) => f !== SHARED && /disputeLabel/i.test(read(f)),
  );
  assert.ok(users.length >= 3, `expected the dispute label on 3 cards, found ${users.join(', ')}`);
  for (const file of users) {
    const src = read(file);
    assert.match(src, /from '\.\.\/DisputeLabel/, `${file} must render the shared label, not its own copy`);
    assert.doesNotMatch(
      src,
      /className="[^"]*tracking-\[0\.1[04]em\][^"]*"[^>]*>\s*\{topic\.disputeLabel/,
      `${file} still hardcodes a tracking treatment next to the raw label`,
    );
  }

  // One size, at or above the floor, and it lives in the shared module.
  const sizes = [...shared.matchAll(/text-\[(\d+(?:\.\d+)?)px\]/g)].map((m) => Number(m[1]));
  assert.ok(sizes.length > 0, 'the shared label must state its size');
  assert.ok(sizes.every((s) => s >= 11), `the shared label must sit on the 11px floor, got ${sizes.join('/')}`);
});

test('tracking is unified onto the canonical value, not tuned to disguise a size', () => {
  // The rule forbids widening letterspacing to make sub-floor text *look* compliant. Here the size
  // moved (10px -> 11px) and the pills were adopted onto SummaryCard's canonical 0.14em, so tracking
  // is now the same everywhere rather than a per-site knob. The property worth pinning is therefore
  // "one tracking value for every rendering", plus "the size is on the floor" (asserted above): a
  // design with one tracking and a 10px size would still fail, and one with 11px and drifting
  // tracking would fail too.
  const shared = read('src/components/DisputeLabel.tsx');
  const trackings = [...shared.matchAll(/tracking-\[([\d.]+)em\]/g)].map((m) => Number(m[1]));
  assert.deepEqual([...new Set(trackings)], [0.14], `expected one canonical tracking, got ${trackings.join('/')}`);
  const sizes = [...shared.matchAll(/text-\[(\d+(?:\.\d+)?)px\]/g)].map((m) => Number(m[1]));
  assert.deepEqual([...new Set(sizes)], [11], `expected one canonical size on the floor, got ${sizes.join('/')}`);
});

test('the principle chips sit on 12px, the threshold the detector uses for body copy', () => {
  // This is the one that looked like a deck artefact. `tiny-text` fired on "11px body text" with no
  // selector, intermittently — 1 run in 3 — and the baseline explained it as deck-dependent. It was
  // not: the IntroCard principle chips are the only 11px uppercase runs on the route, and the detector
  // classifies them as body copy, whose floor is 12px, not as labels, whose floor is 11. Raising them
  // to the next ramp step cleared the rule across three consecutive runs. Pinned so a future "it's only
  // a chip" change does not put the finding back.
  const src = read('src/components/cards/IntroCard.tsx');
  const chips = src.split('\n').filter((l) => /rounded-full bg-\[#CFE8D5\]/.test(l));
  assert.equal(chips.length, 2, 'expected the two principle chips, "No AI Summaries" and "Creative Commons Media"');
  for (const chip of chips) {
    const size = Number((chip.match(/text-\[(\d+(?:\.\d+)?)px\]/) ?? [])[1]);
    assert.ok(size >= 12, `chip renders at ${size}px; the detector reads these as body copy and reports tiny-text below 12px`);
  }
});
