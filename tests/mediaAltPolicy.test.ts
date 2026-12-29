// Story e08s03 — ADR-0002 pins a decorative-or-content decision per <img> surface.
//
// The ADR is prose; this file is the part that can fail. It pins the seven-row contract from
// ADR-0002 (specs/adr/ADR-0002-media-text-alternatives.md) so the policy cannot rot silently:
// each surface's alt/aria-hidden shape, the mediaCaption ladder on both content sites, the
// subject image's aria-label reconciliation, and a guard that forces a decision on any new image
// element in src/ (the established hardcoded-copy-guard pattern).
//
// Anchors are ADR-0002's 2431da6 line numbers; assertions are shape-based, not line-based.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const repo = new URL('..', import.meta.url);
const readSrc = (p: string): string => readFileSync(new URL(p, repo), 'utf8');

const VIEWER = 'src/components/media/RiffleMediaViewer.tsx';

// ---------------------------------------------------------------------------
// The ladder: both content sites render card.mediaCaption || card.title.
// ---------------------------------------------------------------------------

test('both content <img> sites render the mediaCaption ladder, not the bare title', () => {
  const viewer = readSrc(VIEWER);
  // Exactly two content images (subject + modal) take the ladder; a bare alt={card.title} on an
  // <img> is the pre-ADR shape and must not come back.
  const ladderSites = viewer.match(/alt=\{card\.mediaCaption \|\| card\.title\}/g) ?? [];
  assert.equal(ladderSites.length, 2,
    'both content sites (subject image, full-image modal) render card.mediaCaption || card.title — ADR-0002 rows 3+4');
  assert.ok(!/<img[^>]*\n[^>]*alt=\{card\.title\}/.test(viewer),
    'no <img> keeps the bare alt={card.title} — the ladder degrades to the title, never away from it');
});

test('the subject image aria-label names the same description as its alt', () => {
  const viewer = readSrc(VIEWER);
  // aria-label silently overrides alt for assistive tech; the label keeps the action prefix
  // (it is the button's name) and uses the same ladder for the description portion.
  assert.ok(
    viewer.includes('View full uncropped image: ${card.mediaCaption || card.title}'),
    'the subject button aria-label carries the action prefix AND the mediaCaption ladder — ' +
    'no attribute may silently override the decided description (ADR-0002 row 3)',
  );
  // The label is a button's name only because the element is a button (ui-critique P2-1):
  // drop role="button" and every assertion here stays green while the ADR row-3 claim rots.
  const block = viewer.match(/<img[^>]*View full uncropped image[^>]*>/s)?.[0] ?? '';
  assert.match(block, /role="button"/,
    'the subject <img> keeps role="button" — its aria-label is only a button name with the role present');
  assert.match(block, /tabIndex=\{0\}/,
    'the subject <img> keeps tabIndex={0} — ADR-0002 row 3 is "the button that opens it"');
});

// ---------------------------------------------------------------------------
// The decorative sites stay decorative — obligation 10 applied, not re-invented.
// ---------------------------------------------------------------------------

test('both poster surfaces keep the decorative contract: alt="" plus aria-hidden', () => {
  const viewer = readSrc(VIEWER);
  const decorative = viewer.match(/alt=""\s*\n\s*aria-hidden/g) ?? [];
  assert.equal(decorative.length, 2,
    'the video poster and the YouTube poster stay alt="" + aria-hidden — ADR-0002 rows 1+2');
});

// ---------------------------------------------------------------------------
// The guard: a new image element (tag or createElement) fails until ADR-0002 has a row for it.
// ---------------------------------------------------------------------------

const listSourceFiles = (dir: string): string[] =>
  readdirSync(dir).flatMap((entry) => {
    const full = path.join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) return listSourceFiles(full);
    return /\.(ts|tsx|js|jsx)$/.test(entry) ? [full] : [];
  });

test("no image surface beyond ADR-0002's seven pinned rows appears in src/", () => {
  const srcDir = fileURLToPath(new URL('src', repo));
  const hits: string[] = [];
  for (const file of listSourceFiles(srcDir)) {
    const source = readFileSync(file, 'utf8');
    // Strip comments so prose mentions of <img> (as in RiffleMediaViewer's own notes) don't count.
    const stripped = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
    for (const m of stripped.matchAll(/<img\b/g)) {
      hits.push(`${path.relative(srcDir, file)}@${stripped.slice(0, m.index).split('\n').length}`);
    }
    // createElement('img') evades the tag scan (ui-critique P3-1) — same decision required.
    for (const m of stripped.matchAll(/createElement\(\s*['"]img['"]/g)) {
      hits.push(`${path.relative(srcDir, file)}@${stripped.slice(0, m.index).split('\n').length} (createElement)`);
    }
  }
  assert.equal(hits.length, 8,
    `expected exactly the ADR-0002 surfaces in src/ (six <img> tags + two createElement('img') ` +
    `export bitmaps), found ${hits.length}: ${hits.join(', ')}. ` +
    'A new image surface must earn a row in specs/adr/ADR-0002-media-text-alternatives.md AND update this ' +
    'guard\'s expected count/site list — the guard does not read the ADR.');
  const tagHits = hits.filter((h) => !h.endsWith('(createElement)'));
  const createHits = hits.filter((h) => h.endsWith('(createElement)'));
  // The pinned <img> allowlist, by file: four in the media viewer (ADR-0002 rows 1-4), the
  // SummaryCard up-next hero preview (row 6), and the EvalCurateView slide preview (row 7).
  // A tag in any other file — or a second site in either — needs a decision row first.
  const viewerHits = tagHits.filter((h) => h.startsWith('components/media/RiffleMediaViewer.tsx'));
  const heroHits = tagHits.filter((h) => h.startsWith('components/cards/SummaryCard.tsx'));
  assert.equal(viewerHits.length, 4, 'the four pinned viewer <img> tags all live in RiffleMediaViewer.tsx');
  assert.equal(heroHits.length, 1, 'the one pinned SummaryCard <img> is the up-next hero preview (ADR-0002 row 6)');
  const evalHits = tagHits.filter((h) => h.startsWith('components/eval/EvalCurateView.tsx'));
  assert.equal(evalHits.length, 1, 'the one pinned EvalCurateView <img> is the slide preview (ADR-0002 row 7)');
  assert.equal(createHits.length, 2, 'the two pinned createElement(\'img\') export bitmaps live in utils/share.ts (row 5)');
  assert.ok(createHits.every((h) => h.startsWith('utils/share.ts')),
    'createElement(\'img\') outside utils/share.ts needs a decision row first');
});