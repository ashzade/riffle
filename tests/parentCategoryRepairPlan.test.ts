/**
 * e12s02 Phase B (ADR-0013 D12) — the `--map` planning core must be exact:
 * the repair script's dry-run report and its --apply write loop both consume
 * ONE deterministic plan (scripts/parentCategoryRepairPlan.ts), and the
 * owner-approved editorial table is validated strictly before any write can
 * happen (fail loudly, zero writes on any problem). These tests pin the map
 * validation rules, the set-map branch, the untouched Phase A behavior with
 * and without --map, and the committed table itself.
 *
 * Isolation: throwaway DATA_DIR/LOG_DIR before the module loads (same pattern
 * as parentCategoryClassify.test.ts). The planner itself is pure — no I/O.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'riffle-parentcategory-plan-'));
process.env.DATA_DIR = dataDir;
process.env.LOG_DIR = path.join(dataDir, 'logs');

const { parseEditorialMapJson, findEditorialMapEntry, planRepairs } = await import(
  '../scripts/parentCategoryRepairPlan.js'
);
const { classifyParent } = await import('../scripts/parentCategoryClassify.js');

const VALID_ENTRY = { decision: 'M1', group: 'G', from: 'Category:A', to: 'Category:B' };
const bad = (mappings: unknown) => JSON.stringify({ mappings });

const TEST_MAP = parseEditorialMapJson(
  JSON.stringify({
    description: 'test fixture (not the approved table)',
    mappings: [
      {
        decision: 'M1',
        group: 'SCIENTIFIC_PHENOMENON',
        from: 'Category:Pseudoscience',
        to: 'Category:Fringe science',
        cards: 196,
      },
      {
        decision: 'M6',
        group: 'BIOGRAPHICAL_INTRIGUE',
        from: 'Category:Christian hermits',
        to: 'Category:Hermits',
        cards: 2,
      },
    ],
  })
);

function member(id: string, group: string | null, parent: string | null, from: 'pool' | 'archive' = 'archive') {
  return { id, group, parent, from };
}

// ---------------------------------------------------------------------------
// Map validation — every rule from the brief's task 2, failing loudly
// ---------------------------------------------------------------------------

test('valid map: entries parse; cards optional; no group-scoped validation of `to`', () => {
  const entries = parseEditorialMapJson(
    JSON.stringify({
      description: 'fixture',
      mappings: [
        {
          decision: 'M1',
          group: 'SCIENTIFIC_PHENOMENON',
          from: 'Category:Pseudoscience',
          to: 'Category:Fringe science',
          cards: 196,
        },
        // Brief task 2: `to` is NOT validated against the group's taxonomy —
        // this target is not canonical anywhere, and the parser must accept it.
        { decision: 'M3', group: 'CULTURAL_LORE', from: 'Category:Cryptids', to: 'Category:Not even a category' },
      ],
    })
  );
  assert.equal(entries.length, 2);
  assert.deepEqual(entries[0], {
    decision: 'M1',
    group: 'SCIENTIFIC_PHENOMENON',
    from: 'Category:Pseudoscience',
    to: 'Category:Fringe science',
    cards: 196,
  });
  assert.equal('cards' in entries[1], false, 'absent cards must stay absent');
});

test('invalid map: malformed JSON, wrong top level, or missing mappings array', () => {
  assert.throws(() => parseEditorialMapJson('{not json'), /not valid JSON/);
  assert.throws(() => parseEditorialMapJson('[]'), /top level must be a JSON object/);
  assert.throws(() => parseEditorialMapJson('null'), /top level must be a JSON object/);
  assert.throws(() => parseEditorialMapJson('"text"'), /top level must be a JSON object/);
  assert.throws(() => parseEditorialMapJson('{}'), /"mappings" array/);
  assert.throws(() => parseEditorialMapJson('{"mappings": {}}'), /"mappings" array/);
});

test('invalid map: entry must be a JSON object', () => {
  assert.throws(() => parseEditorialMapJson(bad(['x'])), /entry must be a JSON object/);
  assert.throws(() => parseEditorialMapJson(bad([null])), /entry must be a JSON object/);
  assert.throws(() => parseEditorialMapJson(bad([[]])), /entry must be a JSON object/);
});

test('invalid map: decision, group, from must be non-empty strings', () => {
  assert.throws(() => parseEditorialMapJson(bad([{ group: 'G', from: 'Category:A', to: 'Category:B' }])), /"decision" must be a non-empty string/);
  assert.throws(() => parseEditorialMapJson(bad([{ decision: '', group: 'G', from: 'Category:A', to: 'Category:B' }])), /"decision" must be a non-empty string/);
  assert.throws(() => parseEditorialMapJson(bad([{ decision: 'M1', from: 'Category:A', to: 'Category:B' }])), /"group" must be a non-empty string/);
  assert.throws(() => parseEditorialMapJson(bad([{ decision: 'M1', group: 'G', to: 'Category:B' }])), /"from" must be a non-empty string/);
});

test('invalid map: `to` must be a string starting with "Category:" (case-sensitive)', () => {
  assert.throws(() => parseEditorialMapJson(bad([{ decision: 'M1', group: 'G', from: 'Category:A' }])), /"to" must be a string starting with "Category:"/);
  assert.throws(() => parseEditorialMapJson(bad([{ decision: 'M1', group: 'G', from: 'Category:A', to: 'Pseudoscience' }])), /"to" must be a string starting with "Category:"/);
  assert.throws(() => parseEditorialMapJson(bad([{ decision: 'M1', group: 'G', from: 'Category:A', to: 'category:lowercase' }])), /"to" must be a string starting with "Category:"/);
});

test('invalid map: `cards` must be a non-negative integer', () => {
  assert.throws(() => parseEditorialMapJson(bad([{ ...VALID_ENTRY, cards: -1 }])), /"cards" must be a non-negative integer/);
  assert.throws(() => parseEditorialMapJson(bad([{ ...VALID_ENTRY, cards: 1.5 }])), /"cards" must be a non-negative integer/);
  assert.throws(() => parseEditorialMapJson(bad([{ ...VALID_ENTRY, cards: '12' }])), /"cards" must be a non-negative integer/);
  assert.throws(() => parseEditorialMapJson(bad([{ ...VALID_ENTRY, cards: null }])), /"cards" must be a non-negative integer/);
});

test('invalid map: unknown keys within an entry are errors', () => {
  assert.throws(() => parseEditorialMapJson(bad([{ ...VALID_ENTRY, note: 'x' }])), /unknown key "note"/);
  assert.throws(() => parseEditorialMapJson(bad([{ ...VALID_ENTRY, decision_id: 'M1' }])), /unknown key "decision_id"/);
});

test('invalid map: duplicate (group, from) pairs are errors', () => {
  assert.throws(() => parseEditorialMapJson(bad([VALID_ENTRY, { ...VALID_ENTRY }])), /duplicate \(group, from\) pair/);
  // Same `from` under a different group is NOT a duplicate.
  const ok = parseEditorialMapJson(bad([VALID_ENTRY, { ...VALID_ENTRY, group: 'OTHER' }]));
  assert.equal(ok.length, 2);
});

test('invalid map: the thrown error lists EVERY problem (fail loudly, once)', () => {
  // One problem in each of two entries → both must appear in ONE error.
  const twoBad = JSON.stringify({
    mappings: [{ group: 'G', from: 'Category:A', to: 'Category:B' }, { ...VALID_ENTRY, group: 'OTHER', cards: -1 }],
  });
  assert.throws(
    () => parseEditorialMapJson(twoBad),
    (err: Error) => {
      assert.match(err.message, /mappings\[0\]: "decision" must be a non-empty string/);
      assert.match(err.message, /mappings\[1\]: "cards" must be a non-negative integer/);
      assert.match(err.message, /2 problems/);
      return true;
    }
  );
});

test('findEditorialMapEntry: exact, case-sensitive (group, from) lookup', () => {
  assert.equal(findEditorialMapEntry(TEST_MAP, 'SCIENTIFIC_PHENOMENON', 'Category:Pseudoscience')?.decision, 'M1');
  assert.equal(findEditorialMapEntry(TEST_MAP, 'SCIENTIFIC_PHENOMENON', 'category:pseudoscience'), undefined);
  assert.equal(findEditorialMapEntry(TEST_MAP, 'SCIENTIFIC_PHENOMENON', ' Category:Pseudoscience'), undefined);
  assert.equal(findEditorialMapEntry(TEST_MAP, 'BIOGRAPHICAL_INTRIGUE', 'Category:Pseudoscience'), undefined);
  assert.equal(findEditorialMapEntry(null, 'G', 'Category:A'), undefined);
  assert.equal(findEditorialMapEntry(undefined, 'G', 'Category:A'), undefined);
  assert.equal(findEditorialMapEntry(TEST_MAP, null, 'Category:Pseudoscience'), undefined);
  assert.equal(findEditorialMapEntry(TEST_MAP, 'SCIENTIFIC_PHENOMENON', null), undefined);
});

// ---------------------------------------------------------------------------
// planRepairs — the five Phase B behaviors from the brief's task 3
// ---------------------------------------------------------------------------

test('mapped editorial pair: planned as set-map with the approved value', () => {
  const result = planRepairs(
    [member('c1', 'SCIENTIFIC_PHENOMENON', 'Category:Pseudoscience')],
    new Set(['c1']),
    TEST_MAP
  );
  assert.deepEqual(result.planned, [
    {
      id: 'c1',
      group: 'SCIENTIFIC_PHENOMENON',
      parent: 'Category:Pseudoscience',
      klass: 'editorial-candidate',
      action: 'set-map',
      value: 'Category:Fringe science',
      from: 'archive',
    },
  ]);
  assert.equal(result.pairMap.get('SCIENTIFIC_PHENOMENON\u0000Category:Pseudoscience')?.planned, 1);
  assert.equal(result.editorialSkipped.size, 0);
  assert.equal(result.noAction, 0);
});

test('unmapped editorial pair: still skipped, identically with or without a map', () => {
  // 'Category:Fringe physics' is editorial-candidate (the approved table's M2
  // entry) but is NOT in TEST_MAP — no decision covers it, so it stays
  // group-level.
  const m = [member('c1', 'SCIENTIFIC_PHENOMENON', 'Category:Fringe physics')];
  const withMap = planRepairs(m, new Set(['c1']), TEST_MAP);
  const withoutMap = planRepairs(m, new Set(['c1']));
  assert.equal(withMap.planned.length, 0);
  assert.equal(withoutMap.planned.length, 0);
  const key = 'SCIENTIFIC_PHENOMENON\u0000Category:Fringe physics';
  assert.equal(withMap.editorialSkipped.get(key)?.count, 1);
  assert.equal(withoutMap.editorialSkipped.get(key)?.count, 1);
  assert.deepEqual(withMap, withoutMap, 'an unmapped editorial pair must behave identically with or without --map');
});

test('mechanical classes are unaffected by --map (Phase A plan identical)', () => {
  const members = [
    member('c1', 'HISTORICAL_MYSTERY', 'Historical mysteries'), // prefix-fixable → reprefix
    member('c2', 'CULTURAL_LORE', 'Wikipedia DYK'), // source-marker → set-group
    member('c3', 'CULTURAL_LORE', 'Category:Cryptids'), // canonical → no action
    member('c4', 'HISTORICAL_MYSTERY', null), // unrefined → no action
  ];
  const ids = new Set(members.map((m) => m.id));
  const withMap = planRepairs(members, ids, TEST_MAP);
  const withoutMap = planRepairs(members, ids);
  assert.deepEqual(withMap.planned, withoutMap.planned, 'the mechanical plan must not change when --map is added');
  assert.deepEqual(
    withMap.planned.map((p) => [p.id, p.action, p.value]),
    [
      ['c2', 'set-group', 'CULTURAL_LORE'],
      ['c1', 'reprefix', 'Category:Historical mysteries'],
    ]
  );
  assert.equal(withMap.noAction, 2);

  // A map entry can never override a canonical pair — the map branch only
  // fires on editorial-candidate skips.
  const canonicalMap = parseEditorialMapJson(
    JSON.stringify({
      mappings: [{ decision: 'X1', group: 'CULTURAL_LORE', from: 'Category:Cryptids', to: 'Category:Anything' }],
    })
  );
  const overridden = planRepairs([member('c3', 'CULTURAL_LORE', 'Category:Cryptids')], new Set(['c3']), canonicalMap);
  assert.equal(overridden.planned.length, 0);
  assert.equal(overridden.noAction, 1);
});

test('pool-only cards without an active archive row: counted, never written — even when mapped', () => {
  const m = [member('c1', 'SCIENTIFIC_PHENOMENON', 'Category:Pseudoscience', 'pool')];
  const noRow = planRepairs(m, new Set(), TEST_MAP);
  assert.equal(noRow.planned.length, 0);
  assert.equal(noRow.poolOnlyNoRow, 1);
  // Same card WITH an active archive row: writable, planned as set-map.
  const withRow = planRepairs(m, new Set(['c1']), TEST_MAP);
  assert.equal(withRow.planned.length, 1);
  assert.equal(withRow.planned[0].action, 'set-map');
  assert.equal(withRow.poolOnlyNoRow, 0);
});

test('dry-run/apply parity: one deterministic plan feeds both the report and the write loop', () => {
  const members = [
    member('c9', 'BIOGRAPHICAL_INTRIGUE', 'Category:Christian hermits'),
    member('c1', 'SCIENTIFIC_PHENOMENON', 'Category:Pseudoscience'),
    member('c5', 'SCIENTIFIC_PHENOMENON', 'Category:Pseudoscience'),
    member('c3', 'HISTORICAL_MYSTERY', 'Historical mysteries'),
    member('c7', 'CULTURAL_LORE', 'Wikipedia DYK'),
  ];
  const ids = new Set(members.map((m) => m.id));
  const a = planRepairs(members, ids, TEST_MAP);
  const b = planRepairs(members, ids, TEST_MAP);
  assert.deepEqual(a, b, 'the plan must be deterministic — repeated computation cannot diverge');

  // Deterministic (group, parent, id) order — the apply loop writes in it.
  assert.deepEqual(
    a.planned.map((p) => [p.group, p.parent, p.id]),
    [
      ['BIOGRAPHICAL_INTRIGUE', 'Category:Christian hermits', 'c9'],
      ['CULTURAL_LORE', 'Wikipedia DYK', 'c7'],
      ['HISTORICAL_MYSTERY', 'Historical mysteries', 'c3'],
      ['SCIENTIFIC_PHENOMENON', 'Category:Pseudoscience', 'c1'],
      ['SCIENTIFIC_PHENOMENON', 'Category:Pseudoscience', 'c5'],
    ]
  );

  // Every planned change carries the exact (id, value) pair the merge-UPDATE writes.
  for (const p of a.planned) {
    assert.ok(p.id.length > 0);
    assert.ok(p.value.length > 0);
    assert.ok(['reprefix', 'set-group', 'set-map'].includes(p.action));
  }

  // The per-decision report counts (pairMap.planned — dry-run) agree with the
  // grouped write set (planned — apply): same plan, two views.
  const byPair = new Map<string, number>();
  for (const p of a.planned) {
    const k = `${p.group}\u0000${p.parent}`;
    byPair.set(k, (byPair.get(k) ?? 0) + 1);
  }
  assert.equal(byPair.get('SCIENTIFIC_PHENOMENON\u0000Category:Pseudoscience'), 2);
  for (const [k, n] of byPair) {
    assert.equal(a.pairMap.get(k)?.planned, n, `pairMap.planned must match the grouped plan for ${k}`);
  }
});

// ---------------------------------------------------------------------------
// The committed owner-approved table itself
// ---------------------------------------------------------------------------

test('the committed owner-approved map: 25 unique pairs, M1–M9, every entry fires', () => {
  const mapUrl = new URL('../scripts/parentCategoryEditorialMap.json', import.meta.url);
  const entries = parseEditorialMapJson(fs.readFileSync(mapUrl, 'utf-8'));
  assert.equal(entries.length, 25);
  assert.equal(entries.reduce((sum, e) => sum + (e.cards ?? 0), 0), 265, 'snapshot total must stay 265');
  const decisions = new Set(entries.map((e) => e.decision));
  for (const d of ['M1', 'M2', 'M3', 'M4', 'M5', 'M6', 'M7', 'M8', 'M9']) {
    assert.ok(decisions.has(d), `map must contain decision ${d}`);
  }
  const pairs = new Set(entries.map((e) => `${e.group}\u0000${e.from}`));
  assert.equal(pairs.size, 25, '(group, from) pairs must be unique');

  // No dead entries: every mapped (group, from) is an editorial-candidate for
  // its group — the set-map branch only fires on editorial-candidate skips.
  for (const e of entries) {
    assert.equal(
      classifyParent({ group: e.group, parent: e.from }),
      'editorial-candidate',
      `${e.decision}: ${e.group} / ${e.from}`
    );
  }

  // All 25 pairs plan as set-map with the approved `to` values.
  const members = entries.map((e, i) => ({ id: `c${i}`, group: e.group, parent: e.from, from: 'archive' as const }));
  const result = planRepairs(members, new Set(members.map((m) => m.id)), entries);
  assert.equal(result.planned.length, 25);
  assert.equal(result.editorialSkipped.size, 0);
  const valueById = new Map(result.planned.map((p) => [p.id, p.value]));
  for (const [i, e] of entries.entries()) {
    assert.equal(valueById.get(`c${i}`), e.to, `${e.decision}: ${e.group} / ${e.from}`);
  }
});
