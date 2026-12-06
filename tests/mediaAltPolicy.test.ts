// Story e08s03 — ADR-0002 pins a decorative-or-content decision per <img> surface.
//
// The ADR is prose; this file is the part that can fail. It pins the four-site contract from
// ADR-0002 (specs/adr/ADR-0002-media-text-alternatives.md) so the policy cannot rot silently:
// each surface's alt/aria-hidden shape, the mediaCaption ladder on both content sites, the
// subject image's aria-label reconciliation, and a fifth-<img> guard that forces a decision
// on any new image element in src/ (the established hardcoded-copy-guard pattern).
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
// The fifth-<img> guard: a new image element fails until ADR-0002 has a row for it.
// ---------------------------------------------------------------------------

const listSourceFiles = (dir: string): string[] =>
  readdirSync(dir).flatMap((entry) => {
    const full = path.join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) return listSourceFiles(full);
    return /\.(ts|tsx)$/.test(entry) ? [full] : [];
  });

test('no fifth <img> appears in src/ without a decision in ADR-0002', () => {
  const srcDir = fileURLToPath(new URL('src', repo));
  const hits: string[] = [];
  for (const file of listSourceFiles(srcDir)) {
    const source = readFileSync(file, 'utf8');
    // Strip comments so prose mentions of <img> (as in RiffleMediaViewer's own notes) don't count.
    const stripped = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
    for (const m of stripped.matchAll(/<img\b/g)) {
      hits.push(`${path.relative(srcDir, file)}@${stripped.slice(0, m.index).split('\n').length}`);
    }
  }
  assert.equal(hits.length, 4,
    `expected exactly the four ADR-0002 surfaces in src/, found ${hits.length}: ${hits.join(', ')}. ` +
    'A new <img> must earn a row in specs/adr/ADR-0002-media-text-alternatives.md AND update this ' +
    'guard\'s expected count/site list — the guard does not read the ADR.');
  assert.ok(hits.every((h) => h.startsWith('components/media/RiffleMediaViewer.tsx')),
    'the four pinned surfaces all live in the media viewer — an <img> elsewhere needs a decision row first');
});