/**
 * e12s02 Phase B (ADR-0013 D12) — the owner-approved editorial mapping table
 * (card t_c2a1ed0c, 2026-12-17) must stay EXACT: the backfill script writes
 * with it, and a drift between table and taxonomy would silently remap cards
 * to non-canonical parents. These tests pin the taxonomy guard (every target
 * canonical in its entry's group), the exact-match-only contract (case,
 * whitespace, and wrong-group variants never match), and table integrity
 * (25 entries, M1–M9 present, no duplicate keys, no dead entries).
 *
 * PURE module test — no DB, no fs. scripts/parentCategoryEditorialMap.ts
 * imports only constants and pure functions.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { DISCOVERY_CATEGORIES } from '../src/data/curationConfig.ts';
import { classifyParent } from '../scripts/parentCategoryClassify.ts';
import { APPROVED_EDITORIAL_MAPPINGS, planEditorialMapping } from '../scripts/parentCategoryEditorialMap.ts';

test('taxonomy guard: every approved target is canonical within its entry group', () => {
  for (const entry of APPROVED_EDITORIAL_MAPPINGS) {
    assert.ok(
      DISCOVERY_CATEGORIES[entry.group].includes(entry.target),
      `${entry.decision}: target "${entry.target}" is not canonical in ${entry.group} — the taxonomy drifted from the approved table`
    );
  }
});

test('exact match only: case, whitespace, and wrong-group variants return null', () => {
  const m1 = { group: 'SCIENTIFIC_PHENOMENON', parent: 'Category:Pseudoscience' };
  assert.deepEqual(planEditorialMapping(m1), {
    action: 'map',
    value: 'Category:Fringe science',
    decision: 'M1',
  });
  // Lowercase `category:` prefix is not the canonical spelling.
  assert.equal(planEditorialMapping({ ...m1, parent: 'category:Pseudoscience' }), null);
  // Leading/trailing whitespace never trims into a match.
  assert.equal(planEditorialMapping({ ...m1, parent: ' Category:Pseudoscience' }), null);
  assert.equal(planEditorialMapping({ ...m1, parent: 'Category:Pseudoscience ' }), null);
  // Same parent under a different group is NOT remapped (no cross-group matching).
  assert.equal(planEditorialMapping({ group: 'CULTURAL_LORE', parent: 'Category:Pseudoscience' }), null);
  assert.equal(planEditorialMapping({ group: 'HISTORICAL_MYSTERY', parent: 'Category:Curse tablets' }), null);
  // Missing or unknown groups never match.
  assert.equal(planEditorialMapping({ group: null, parent: 'Category:Pseudoscience' }), null);
  assert.equal(planEditorialMapping({ group: undefined, parent: 'Category:Curse tablets' }), null);
  assert.equal(planEditorialMapping({ group: 'SCIENTIFIC', parent: 'Category:Pseudoscience' }), null);
});

test('table integrity: exactly 25 entries, decisions M1–M9 all present, no duplicate (group, parent) keys', () => {
  assert.equal(APPROVED_EDITORIAL_MAPPINGS.length, 25);
  const decisions = new Set(APPROVED_EDITORIAL_MAPPINGS.map((e) => e.decision));
  for (const decision of ['M1', 'M2', 'M3', 'M4', 'M5', 'M6', 'M7', 'M8', 'M9']) {
    assert.ok(decisions.has(decision), `decision ${decision} is missing from the approved table`);
  }
  const keys = new Set(APPROVED_EDITORIAL_MAPPINGS.map((e) => `${e.group}\u0000${e.parent}`));
  assert.equal(keys.size, APPROVED_EDITORIAL_MAPPINGS.length, 'duplicate (group, parent) keys in the approved table');
});

test('table integrity: no dead entry — every parent is an editorial-candidate for its group', () => {
  // A parent that already classifies canonical/unrefined/prefix-fixable (or a
  // source marker — the backfill only plans editorial-candidates) would mean
  // the table and the taxonomy disagree: a dead entry the script could never
  // write. editorial-candidate is the only class the backfill acts on.
  for (const entry of APPROVED_EDITORIAL_MAPPINGS) {
    const klass = classifyParent({ group: entry.group, parent: entry.parent });
    assert.equal(
      klass,
      'editorial-candidate',
      `${entry.decision}: parent "${entry.parent}" classifies as "${klass}" for ${entry.group} — table and taxonomy disagree`
    );
  }
});

test('every approved entry produces its plan through planEditorialMapping', () => {
  for (const entry of APPROVED_EDITORIAL_MAPPINGS) {
    const plan = planEditorialMapping({ group: entry.group, parent: entry.parent });
    assert.notEqual(plan, null, `${entry.decision}: approved entry produced no plan`);
    assert.equal(plan?.action, 'map');
    assert.equal(plan?.value, entry.target);
    assert.equal(plan?.decision, entry.decision);
  }
});
