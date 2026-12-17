/**
 * e12s02 Phase A (ADR-0013 D12) — the shared parentCategory classifier and
 * repair-decision function must be exact: the audit script measures with it,
 * the repair script writes with it, and the editorial-candidate gate depends
 * on its conservatism. These tests pin the rule order, the exact repair
 * values, and the case-sensitivity of the `Category:` prefix.
 *
 * Isolation: throwaway DATA_DIR/LOG_DIR before the module loads (same pattern
 * as contentPoolSeams.test.ts). The classifier itself is pure — no I/O.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'riffle-parentcategory-'));
process.env.DATA_DIR = dataDir;
process.env.LOG_DIR = path.join(dataDir, 'logs');

const {
  SOURCE_MARKER_PARENTS,
  classifyParent,
  planParentRepair,
  isNarrativeGroup,
} = await import('../scripts/parentCategoryClassify.js');

test('canonical parent: classified canonical, repair plan is null (no action)', () => {
  assert.equal(classifyParent({ group: 'HISTORICAL_MYSTERY', parent: 'Category:Historical mysteries' }), 'canonical');
  assert.equal(planParentRepair({ group: 'HISTORICAL_MYSTERY', parent: 'Category:Historical mysteries' }), null);
  // Same category on a DIFFERENT group is not canonical (see cross-group test).
  assert.equal(classifyParent({ group: 'CULTURAL_LORE', parent: 'Category:Cryptids' }), 'canonical');
  assert.equal(planParentRepair({ group: 'CULTURAL_LORE', parent: 'Category:Cryptids' }), null);
});

test('prefix-fixable in-group: repair re-adds the exact `Category:` value', () => {
  // The 2026-12-16 report's class-a shapes.
  assert.equal(classifyParent({ group: 'HISTORICAL_MYSTERY', parent: 'Historical mysteries' }), 'prefix-fixable');
  assert.deepEqual(
    planParentRepair({ group: 'HISTORICAL_MYSTERY', parent: 'Historical mysteries' }),
    { action: 'reprefix', value: 'Category:Historical mysteries' }
  );
  assert.equal(classifyParent({ group: 'HISTORICAL_MYSTERY', parent: 'Archaeological mysteries' }), 'prefix-fixable');
  assert.deepEqual(
    planParentRepair({ group: 'HISTORICAL_MYSTERY', parent: 'Archaeological mysteries' }),
    { action: 'reprefix', value: 'Category:Archaeological mysteries' }
  );
  assert.equal(classifyParent({ group: 'SCIENTIFIC_PHENOMENON', parent: 'Accidental discoveries' }), 'prefix-fixable');
  assert.deepEqual(
    planParentRepair({ group: 'SCIENTIFIC_PHENOMENON', parent: 'Accidental discoveries' }),
    { action: 'reprefix', value: 'Category:Accidental discoveries' }
  );
  assert.equal(classifyParent({ group: 'SCIENTIFIC_PHENOMENON', parent: 'Obsolete scientific theories' }), 'prefix-fixable');
  assert.deepEqual(
    planParentRepair({ group: 'SCIENTIFIC_PHENOMENON', parent: 'Obsolete scientific theories' }),
    { action: 'reprefix', value: 'Category:Obsolete scientific theories' }
  );
  // Prefix-stripped Feral children variant on BIOGRAPHICAL_INTRIGUE (canonical
  // home of Category:Feral children).
  assert.deepEqual(
    planParentRepair({ group: 'BIOGRAPHICAL_INTRIGUE', parent: 'Feral children' }),
    { action: 'reprefix', value: 'Category:Feral children' }
  );
  // Prefix-stripped canonical on CULTURAL_LORE.
  assert.deepEqual(
    planParentRepair({ group: 'CULTURAL_LORE', parent: 'Cryptids' }),
    { action: 'reprefix', value: 'Category:Cryptids' }
  );
});

test('source-marker: repair sets the bare group name (class b)', () => {
  assert.equal(classifyParent({ group: 'CULTURAL_LORE', parent: 'Wikipedia DYK' }), 'source-marker');
  assert.deepEqual(
    planParentRepair({ group: 'CULTURAL_LORE', parent: 'Wikipedia DYK' }),
    { action: 'set-group', value: 'CULTURAL_LORE' }
  );
  assert.deepEqual(
    planParentRepair({ group: 'HISTORICAL_MYSTERY', parent: 'Historical Enigmas' }),
    { action: 'set-group', value: 'HISTORICAL_MYSTERY' }
  );
  assert.deepEqual(
    planParentRepair({ group: 'BIOGRAPHICAL_INTRIGUE', parent: 'Wiki' }),
    { action: 'set-group', value: 'BIOGRAPHICAL_INTRIGUE' }
  );
  // The allowlist is exactly the brief's ten markers.
  assert.deepEqual([...SOURCE_MARKER_PARENTS].sort(), [
    'Ancient Engineering',
    'Cosmic Anomalies',
    'Extreme Earth',
    'Global Exploration',
    'Historical Archive',
    'Historical Economics',
    'Historical Enigmas',
    'Notable Historical Figures',
    'Wiki',
    'Wikipedia DYK',
  ]);
  // Every allowlist entry classifies as source-marker on a valid group.
  for (const marker of SOURCE_MARKER_PARENTS) {
    assert.equal(classifyParent({ group: 'INTERNET_FOLKLORE', parent: marker }), 'source-marker');
  }
});

test('bare group name: unrefined, no-op (never junk, never repaired)', () => {
  assert.equal(classifyParent({ group: 'CULTURAL_LORE', parent: 'CULTURAL_LORE' }), 'unrefined');
  assert.equal(planParentRepair({ group: 'CULTURAL_LORE', parent: 'CULTURAL_LORE' }), null);
  // A bare name of ANOTHER group is still a bare enum name → unrefined no-op
  // (the brief's rule is written against the enum, not the card's own group).
  assert.equal(classifyParent({ group: 'CULTURAL_LORE', parent: 'HISTORICAL_MYSTERY' }), 'unrefined');
  assert.equal(planParentRepair({ group: 'CULTURAL_LORE', parent: 'HISTORICAL_MYSTERY' }), null);
  assert.ok(isNarrativeGroup('SCIENTIFIC_PHENOMENON'));
  assert.ok(!isNarrativeGroup('Category:Historical mysteries'));
  assert.ok(!isNarrativeGroup('cultural_lore'));
});

test('null/empty parent: unrefined no-op (already group-level)', () => {
  for (const parent of [null, undefined, '', '   ']) {
    assert.equal(classifyParent({ group: 'HISTORICAL_MYSTERY', parent }), 'unrefined');
    assert.equal(planParentRepair({ group: 'HISTORICAL_MYSTERY', parent }), null);
  }
});

test('cross-group canonical and prefix-strippable: editorial skip, never repaired', () => {
  // Category:Impostors canonical home is CRIME_AND_DECEPTION; on BIOGRAPHICAL
  // rows it is cross-group canonical → editorial.
  assert.equal(classifyParent({ group: 'BIOGRAPHICAL_INTRIGUE', parent: 'Category:Impostors' }), 'editorial-candidate');
  assert.deepEqual(planParentRepair({ group: 'BIOGRAPHICAL_INTRIGUE', parent: 'Category:Impostors' }), {
    action: 'skip',
    reason: 'editorial-candidate — owner approval required (ADR-0013 D12)',
  });
  // Prefix-strippable but canonical home is another group → editorial.
  assert.equal(classifyParent({ group: 'SCIENTIFIC_PHENOMENON', parent: 'Cryptids' }), 'editorial-candidate');
  assert.equal(planParentRepair({ group: 'SCIENTIFIC_PHENOMENON', parent: 'Cryptids' })?.action, 'skip');
  assert.equal(classifyParent({ group: 'CULTURAL_LORE', parent: 'Historical mysteries' }), 'editorial-candidate');
  assert.equal(planParentRepair({ group: 'CULTURAL_LORE', parent: 'Historical mysteries' })?.action, 'skip');
  assert.equal(classifyParent({ group: 'BIOGRAPHICAL_INTRIGUE', parent: 'Obsolete scientific theories' }), 'editorial-candidate');
  assert.equal(planParentRepair({ group: 'BIOGRAPHICAL_INTRIGUE', parent: 'Obsolete scientific theories' })?.action, 'skip');
});

test('non-taxonomy Wikipedia category: editorial skip', () => {
  assert.equal(classifyParent({ group: 'SCIENTIFIC_PHENOMENON', parent: 'Category:Pseudoscience' }), 'editorial-candidate');
  assert.equal(planParentRepair({ group: 'SCIENTIFIC_PHENOMENON', parent: 'Category:Pseudoscience' })?.action, 'skip');
  assert.equal(classifyParent({ group: 'SCIENTIFIC_PHENOMENON', parent: 'Category:Fringe physics' }), 'editorial-candidate');
  // ARG harvests pre-ADR-0012 names — editorial until the owner table lands.
  assert.equal(
    classifyParent({ group: 'INTERNET_FOLKLORE', parent: 'Category:Promotional alternate reality games' }),
    'editorial-candidate'
  );
  assert.equal(
    planParentRepair({ group: 'INTERNET_FOLKLORE', parent: 'Category:Promotional alternate reality games' })?.action,
    'skip'
  );
});

test('article-title-looking parent: editorial skip', () => {
  const titles = [
    '16th episode of the 7th season of Family Guy',
    'Music from the vehicular soccer video game Rocket League',
    'Village in American Samoa, United States of America',
    '1970 aircraft hijacking',
    'Soviet World War II sniper (1924–1945)',
  ];
  for (const title of titles) {
    assert.equal(classifyParent({ group: 'HISTORICAL_MYSTERY', parent: title }), 'editorial-candidate');
    assert.equal(planParentRepair({ group: 'HISTORICAL_MYSTERY', parent: title })?.action, 'skip');
  }
});

test('`Category:` prefix matching is exact and case-sensitive', () => {
  // Lowercase prefix is NOT the canonical prefix → not prefix-fixable.
  assert.equal(classifyParent({ group: 'SCIENTIFIC_PHENOMENON', parent: 'category:hoaxes in science' }), 'editorial-candidate');
  assert.equal(planParentRepair({ group: 'SCIENTIFIC_PHENOMENON', parent: 'category:hoaxes in science' })?.action, 'skip');
  // Mis-cased canonical name is not canonical and not prefix-fixable.
  assert.equal(classifyParent({ group: 'HISTORICAL_MYSTERY', parent: 'Category:historical mysteries' }), 'editorial-candidate');
  assert.equal(classifyParent({ group: 'HISTORICAL_MYSTERY', parent: 'category:Historical mysteries' }), 'editorial-candidate');
  // Exact-cased values stay canonical / prefix-fixable.
  assert.equal(classifyParent({ group: 'HISTORICAL_MYSTERY', parent: 'Category:Historical mysteries' }), 'canonical');
  assert.equal(classifyParent({ group: 'HISTORICAL_MYSTERY', parent: 'Historical mysteries' }), 'prefix-fixable');
  // Whitespace padding defeats exact matching → editorial (no silent trim).
  assert.equal(classifyParent({ group: 'HISTORICAL_MYSTERY', parent: ' Historical mysteries ' }), 'editorial-candidate');
});

test('missing or unknown group: classification stays total, repairs stay conservative', () => {
  // Source marker with no valid group: classified, but NOT repaired — there
  // is no bare group name to write (conservative no-write choice).
  assert.equal(classifyParent({ group: null, parent: 'Wikipedia DYK' }), 'source-marker');
  assert.equal(planParentRepair({ group: null, parent: 'Wikipedia DYK' })?.action, 'skip');
  assert.equal(classifyParent({ group: 'NOT_A_GROUP', parent: 'Wikipedia DYK' }), 'source-marker');
  assert.equal(planParentRepair({ group: 'NOT_A_GROUP', parent: 'Wikipedia DYK' })?.action, 'skip');
  // Canonical-looking parent under an unknown group is not canonical.
  assert.equal(classifyParent({ group: 'NOT_A_GROUP', parent: 'Category:Historical mysteries' }), 'editorial-candidate');
  assert.equal(planParentRepair({ group: 'NOT_A_GROUP', parent: 'Category:Historical mysteries' })?.action, 'skip');
  // Unknown group + prefix-strippable name: no group taxonomy to match → editorial.
  assert.equal(classifyParent({ group: undefined, parent: 'Historical mysteries' }), 'editorial-candidate');
});