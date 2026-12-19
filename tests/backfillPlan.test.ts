import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCategorySearchPlan,
  computeGroupTargets,
  interleaveCandidatesByGroup,
  parseIntFlag,
  resolveCanonicalParentCategory,
  type BackfillCandidate,
} from '../server/backfillPlan.js';
import { DISCOVERY_CATEGORIES, NARRATIVE_GROUPS } from '../src/data/curationConfig.js';

test('buildCategorySearchPlan covers all 9 narrative groups and canonical categories', () => {
  const plan = buildCategorySearchPlan();
  const totalExpected = NARRATIVE_GROUPS.reduce(
    (sum, g) => sum + DISCOVERY_CATEGORIES[g].length,
    0
  );
  assert.equal(plan.length, totalExpected);

  const seenGroups = new Set(plan.map((p) => p.group));
  for (const group of NARRATIVE_GROUPS) {
    assert.ok(seenGroups.has(group), `missing group ${group}`);
  }

  for (const spec of plan) {
    assert.ok(spec.query.trim().length > 0, `empty query for ${spec.parentCategory}`);
    assert.ok(
      DISCOVERY_CATEGORIES[spec.group].includes(spec.parentCategory),
      `non-canonical parentCategory ${spec.parentCategory} for ${spec.group}`
    );
  }
});

test('computeGroupTargets water-fills under-represented groups first', () => {
  const targets = computeGroupTargets({
    totalLimit: 90,
    existingCounts: {
      HISTORICAL_MYSTERY: 100,
      SCIENTIFIC_PHENOMENON: 80,
      BIOGRAPHICAL_INTRIGUE: 80,
      CULTURAL_LORE: 80,
      CRIME_AND_DECEPTION: 80,
      DISASTERS_AND_FAILURES: 80,
      LOST_INGENUITY: 20,
      CELESTIAL_ODDITIES: 20,
      INTERNET_FOLKLORE: 50,
    },
  });

  const sum = NARRATIVE_GROUPS.reduce((acc, g) => acc + targets[g], 0);
  assert.equal(sum, 90);
  // Groups already at 100 or 80 get nothing while the 3 new groups catch up.
  assert.equal(targets.HISTORICAL_MYSTERY, 0);
  assert.equal(targets.LOST_INGENUITY, 40);
  assert.equal(targets.CELESTIAL_ODDITIES, 40);
  assert.equal(targets.INTERNET_FOLKLORE, 10);
});

test('computeGroupTargets allocates 100% to focusGroup when specified', () => {
  const targets = computeGroupTargets({
    totalLimit: 40,
    existingCounts: { LOST_INGENUITY: 5, HISTORICAL_MYSTERY: 0 },
    focusGroup: 'LOST_INGENUITY',
  });
  assert.equal(targets.LOST_INGENUITY, 40);
  for (const g of NARRATIVE_GROUPS) {
    if (g !== 'LOST_INGENUITY') assert.equal(targets[g], 0);
  }
});

test('computeGroupTargets balances evenly across empty archive for 1,000 topics', () => {
  const targets = computeGroupTargets({
    totalLimit: 1000,
    existingCounts: {},
  });
  const values = NARRATIVE_GROUPS.map((g) => targets[g]);
  assert.equal(values.reduce((a, b) => a + b, 0), 1000);
  assert.ok(Math.max(...values) - Math.min(...values) <= 1);
});

test('interleaveCandidatesByGroup prioritizes higher-need groups round-robin', () => {
  const candidates: BackfillCandidate[] = [
    { title: 'A1', group: 'HISTORICAL_MYSTERY', parentCategory: 'Category:Historical mysteries', query: 'q' },
    { title: 'A2', group: 'HISTORICAL_MYSTERY', parentCategory: 'Category:Historical mysteries', query: 'q' },
    { title: 'B1', group: 'LOST_INGENUITY', parentCategory: 'Category:Ancient Greek technology', query: 'q' },
    { title: 'B2', group: 'LOST_INGENUITY', parentCategory: 'Category:Ancient Greek technology', query: 'q' },
    { title: 'C1', group: 'INTERNET_FOLKLORE', parentCategory: 'Category:Internet hoaxes', query: 'q' },
  ];
  const out = interleaveCandidatesByGroup(candidates, {
    HISTORICAL_MYSTERY: 2,
    LOST_INGENUITY: 10,
    INTERNET_FOLKLORE: 5,
  });
  assert.deepEqual(
    out.map((c) => c.title),
    ['B1', 'C1', 'A1', 'B2', 'A2']
  );
});

test('resolveCanonicalParentCategory enforces canonical DISCOVERY_CATEGORIES membership', () => {
  assert.equal(
    resolveCanonicalParentCategory('CRIME_AND_DECEPTION', 'Category:Art forgeries'),
    'Category:Art forgeries'
  );
  assert.equal(
    resolveCanonicalParentCategory('CRIME_AND_DECEPTION', 'Art forgeries'),
    DISCOVERY_CATEGORIES.CRIME_AND_DECEPTION[0]
  );
  assert.equal(
    resolveCanonicalParentCategory('LOST_INGENUITY', 'Category:Ghost ships'),
    DISCOVERY_CATEGORIES.LOST_INGENUITY[0]
  );
});

test('parseIntFlag handles valid, missing, invalid, and clamped values', () => {
  assert.equal(parseIntFlag(['--limit', '250'], '--limit', 50, 1), 250);
  assert.equal(parseIntFlag(['--limit'], '--limit', 50, 1), 50);
  assert.equal(parseIntFlag(['--limit', 'abc'], '--limit', 50, 1), 50);
  assert.equal(parseIntFlag(['--limit', '-5'], '--limit', 50, 1), 1);
  assert.equal(parseIntFlag(['--sroffset', '0'], '--sroffset', 10, 0), 0);
});
