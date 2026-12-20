// story: e01s02
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// e01s02: functional text meets the detector's 11px legibility floor.
//
// Three call sites rendered content-bearing labels below the floor, at two different sizes, and one of
// them (the dispute label) rendered the *same datum* at 11px on a neighbouring card. The defect is
// therefore two things: a sub-floor size, and a shared piece of UI with no shared definition. A test
// that only checked "no 10px in src/components/cards" would have gone green the moment someone renamed
// the size and left the divergence in place, so both halves are asserted here.
//
// The sweep covers every component under src/components, not just cards/: the shared dispute chip
// lives at src/components/DisputeLabel.tsx, and a sweep scoped to cards/ stopped being able to see the
// one file that owns the label — which is the same class of hole this story exists to close.
const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..');
const COMPONENTS = path.join(REPO, 'src', 'components');

const walk = (dir: string): string[] =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const rel = path.join(dir, e.name);
    return e.isDirectory() ? walk(rel) : e.name.endsWith('.tsx') ? [rel] : [];
  });

const componentFiles = walk(COMPONENTS).map((f) => path.relative(REPO, f).split(path.sep).join('/'));
const read = (rel: string): string => fs.readFileSync(path.join(REPO, rel), 'utf-8');

// Sizes below the floor that this sweep deliberately does not fail, each owned by a named story.
// The point of listing them is that the list is asserted: an entry whose line no longer matches is a
// failure, so the exemptions cannot outlive the defect, and a new sub-floor size anywhere in the
// component tree is a failure too.
// e01s03 emptied this list. The fan's eight labels (four at 9.5px on mobile, four at
// clamp(9px, …) on the wide layout) are the only sub-floor text the sweep ever had to tolerate, and
// they are now decoration rather than type. Both exemptions expired on their own: the assertion below
// fails when a listed pattern stops matching its count, so the list could not quietly outlive the
// defect it described. Keeping an empty-but-asserted shape is deliberate — the sweep still fails on
// any *new* sub-floor size, and this comment is where the next exemption must be justified.
const KNOWN_BELOW_FLOOR: { file: string; match: RegExp; count: number; owner: string }[] = [];

const exemptHits = (hits: { file: string; text: string }[]) =>
  KNOWN_BELOW_FLOOR.flatMap((k) => hits.filter((h) => h.file === k.file && k.match.test(h.text)));

const SUB_FLOOR = /text-\[(\d+(?:\.\d+)?)px\]/g;
// A clamp()'s first argument is its floor: clamp(9px, 0.9vw, 12px) renders 9px on a narrow desktop,
// which no mobile-viewport gate can observe. It is matched here so the blind spot is at least named.
const SUB_FLOOR_CLAMP = /text-\[clamp\((\d+(?:\.\d+)?)px/g;

const belowFloor = () => {
  const hits: { file: string; line: number; text: string; size: number }[] = [];
  for (const file of componentFiles) {
    read(file)
      .split('\n')
      .forEach((line, i) => {
        for (const m of line.matchAll(SUB_FLOOR)) {
          const size = Number(m[1]);
          if (size < 11) hits.push({ file, line: i + 1, text: line.trim(), size });
        }
        for (const m of line.matchAll(SUB_FLOOR_CLAMP)) {
          const size = Number(m[1]);
          if (size < 11) hits.push({ file, line: i + 1, text: line.trim(), size });
        }
      });
  }
  return hits;
};

test('no functional text renders below the 11px floor except where a story owns it', () => {
  const hits = belowFloor();
  // Every hit must be covered by an exemption, and each exemption must cover exactly the number of
  // lines it claims. A count that no longer matches means either the defect was fixed — delete the
  // entry — or it spread — fix the code.
  const unmatched = hits.filter((h) => !exemptHits([h]).length);
  assert.deepEqual(
    unmatched,
    [],
    `functional text below 11px with no owning story:\n${unmatched.map((h) => `${h.file}:${h.line} (${h.size}px)  ${h.text.slice(0, 90)}`).join('\n')}`,
  );
  for (const k of KNOWN_BELOW_FLOOR) {
    const covered = hits.filter((h) => h.file === k.file && k.match.test(h.text));
    assert.equal(
      covered.length,
      k.count,
      `the sweep exempts ${k.count} line(s) matching ${k.match} in ${k.file} (${k.owner}); found ${covered.length}. Update the entry only when the owner story ships.`,
    );
  }
});

test('the dispute label has one definition, not three copies of a class string', () => {
  // The same topic.disputeLabel rendered as a bordered 10px pill on NarrativeHookCard and
  // StatementTwistCard and as a bare 11px text run on SummaryCard. Two sizes and two treatments for
  // one datum on adjacent cards inside one deck is the inconsistency this story exists to remove, and
  // copying a class string to a fourth card would reproduce it.
  const SHARED = 'src/components/DisputeLabel.tsx';
  assert.ok(fs.existsSync(path.join(REPO, SHARED)), `${SHARED} must exist — the label needs one home`);
  const shared = read(SHARED);

  const users = componentFiles.filter((f) => f !== SHARED && /disputeLabel/i.test(read(f)));
  assert.ok(users.length >= 3, `expected the dispute label on 3 cards, found ${users.join(', ')}`);
  for (const file of users) {
    assert.match(read(file), /from '[^']*DisputeLabel/, `${file} must render the shared label, not its own copy`);
  }

  // The treatment, not just the import: the ochre label colour combined with uppercase mono is what
  // a re-copied chip would look like. Asserting on the raw class string instead (the first version of
  // this test did) missed the shape NarrativeHookCard actually used, because that card rendered the
  // label through a local `const dispute = topic?.disputeLabel`.
  for (const file of componentFiles) {
    if (file === SHARED) continue;
    const src = read(file);
    const duplicated = src
      .split('\n')
      .some((l) => /text-\[#8A6420\]/.test(l) && /uppercase/.test(l) && /font-mono/.test(l));
    assert.ok(!duplicated, `${file} rebuilds the dispute label's treatment inline; it belongs to ${SHARED}`);
  }

  const sizes = [...shared.matchAll(SUB_FLOOR)].map((m) => Number(m[1]));
  assert.ok(sizes.length > 0, 'the shared label must state its size');
  assert.ok(sizes.every((s) => s >= 11), `the shared label must sit on the 11px floor, got ${sizes.join('/')}`);
});

test('tracking is unified onto the canonical value, not tuned to disguise a size', () => {
  // The rule forbids widening letterspacing to make sub-floor text *look* compliant. Here the size
  // moved (10px -> 11px) and the pills were adopted onto SummaryCard's canonical 0.14em, so tracking
  // is one value for every rendering. Pinned with the size so a design that keeps one tracking at 10px
  // still fails, and one that keeps 11px and lets tracking drift fails too.
  const shared = read('src/components/DisputeLabel.tsx');
  const trackings = [...shared.matchAll(/tracking-\[([\d.]+)em\]/g)].map((m) => Number(m[1]));
  assert.deepEqual([...new Set(trackings)], [0.14], `expected one canonical tracking, got ${trackings.join('/')}`);
  const sizes = [...shared.matchAll(SUB_FLOOR)].map((m) => Number(m[1]));
  assert.deepEqual([...new Set(sizes)], [11], `expected one canonical size on the floor, got ${sizes.join('/')}`);
});

test('the principle chips hold 12px at every breakpoint the class string names', () => {
  // Which elements the detector calls body copy is the gate's judgement, not this file's: the tree
  // holds many 11px uppercase runs and only some of them trip tiny-text. What is pinned here is the
  // measured outcome for the two chips that did trip it, in the shape that actually regresses —
  // a responsive down-shift (`text-[12px] sm:text-[11px]`) satisfies a check that reads the first
  // match and fails the detector at the viewport the class targets.
  const src = read('src/components/cards/IntroCard.tsx');
  // lastIndexOf, not indexOf: the desktop trust line renders the same two strings
  // verbatim ("Human-written, no AI summaries &middot; Free, open media") and sits ABOVE
  // the mobile chips in this file, so the first occurrence is the trust line's 11px span,
  // not a chip. The chips are the last occurrence of both strings. The pin still bites:
  // a sub-floor size on either chip span fails this test.
  for (const label of ['Human-written, no AI summaries', 'Free, open media']) {
    const at = src.lastIndexOf(label);
    assert.ok(at >= 0, `the principle chip "${label}" is gone; update this test rather than deleting it silently`);
    const tagStart = src.lastIndexOf('<span', at);
    assert.ok(tagStart >= 0, `no opening span found for chip "${label}"`);
    const tag = src.slice(tagStart, src.indexOf('>', at) + 1);
    const sizes = [...tag.matchAll(SUB_FLOOR)].map((m) => Number(m[1]));
    assert.ok(sizes.length >= 1, `chip "${label}" names no literal px size: ${tag.slice(0, 120)}`);
    const smallest = Math.min(...sizes);
    assert.ok(
      smallest >= 12,
      `chip "${label}" renders as small as ${smallest}px somewhere in "${tag.replace(/\s+/g, ' ').slice(0, 140)}"; the detector reads these as body copy and reports tiny-text below 12px`,
    );
  }
});

test('the fan carries decoration, not text a reader is meant to read', () => {
  // e01s03's requirement is "legible or not text". The fan's geometry cannot be made legible — each
  // back card shows a ~28px sliver of a 112px face, so any word at the floor is covered by the next
  // card — so the labels became ribs. This asserts the outcome structurally: both fans (the wide one
  // and the mobile one) still hide behind aria-hidden, each back card carries a rib block, and the
  // only text left inside a fan is the front card's own label, which sits at or above the floor.
  const src = read('src/components/cards/IntroCard.tsx');
  const ribs = (src.match(/<FanRibs /g) ?? []).length;
  assert.equal(ribs, 6, `expected three rib blocks in each of the two fans, found ${ribs}`);
  const hidden = (src.match(/aria-hidden="true"/g) ?? []).length;
  assert.ok(hidden >= 2, `both fan containers must stay aria-hidden; found ${hidden}`);
  for (const fan of fanBodies(src)) {
    for (const size of [...fan.matchAll(SUB_FLOOR)].map((m) => Number(m[1]))) {
      assert.ok(size >= 11, `the fan renders real text at ${size}px; it must be >= the 11px floor or not text`);
    }
  }
});

/** The JSX of each fanned-deck container, from its aria-hidden div to its close. */
function fanBodies(src: string): string[] {
  const tags = [...src.matchAll(/<div\b|<\/div>/g)]; // opening and closing divs, in order
  const out: string[] = [];
  for (const m of src.matchAll(/aria-hidden="true"/g)) {
    const start = src.lastIndexOf('<div', m.index);
    let depth = 0;
    for (const t of tags) {
      if (t.index < start) continue;
      depth += t[0] === '<div' ? 1 : -1;
      if (depth === 0) {
        out.push(src.slice(start, t.index + t[0].length));
        break;
      }
    }
  }
  return out;
}
