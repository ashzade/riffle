/**
 * Phase 0 of docs/v2/v2-categories.md — the narrative-group / discovery-
 * category configuration must stay consistent between the client
 * (src/services/curationSources.ts) and the server (server/contentPool.ts).
 *
 * Both now derive from src/data/curationConfig.ts; these tests pin the
 * invariants so a future re-introduction of a second literal list is
 * caught at CI time.
 */

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import {
  NARRATIVE_GROUPS,
  NARRATIVE_GROUP_META,
  NARRATIVE_GROUP_DISPLAY_LABELS,
  DISCOVERY_CATEGORIES,
  SECTION_HEADER_HOOKS,
  isTitleExcludedForGroup,
  type NarrativeGroup,
} from '../src/data/curationConfig.js';
import { DISCOVERY_TARGETS, DISCOVERY_GROUPS, nextDiscoveryTarget, __resetDiscoveryRotationForTesting } from '../src/services/curationSources.js';

describe('curationConfig: shared invariants', () => {
  test('every group has a display label and at least one category', () => {
    for (const group of NARRATIVE_GROUPS) {
      assert.ok(
        NARRATIVE_GROUP_DISPLAY_LABELS[group],
        `group ${group} has no display label`,
      );
      assert.ok(
        DISCOVERY_CATEGORIES[group]?.length > 0,
        `group ${group} has no categories`,
      );
    }
    assert.equal(NARRATIVE_GROUP_META.length, NARRATIVE_GROUPS.length);
    // Floor: a group with fewer than 3 categories can't sustain rotation.
    for (const group of NARRATIVE_GROUPS) {
      assert.ok(
        DISCOVERY_CATEGORIES[group].length >= 3,
        `group ${group} has fewer than 3 categories`,
      );
    }
  });

  test('category names are valid MediaWiki categories', () => {
    for (const group of NARRATIVE_GROUPS) {
      for (const cat of DISCOVERY_CATEGORIES[group]) {
        assert.match(
          cat,
          /^Category:\S.*$/,
          `${group}: ${cat} does not look like a MediaWiki category`,
        );
      }
    }
  });

  test('each category belongs to exactly one group (no cross-group duplicates)', () => {
    const seen = new Map<string, string>();
    for (const group of NARRATIVE_GROUPS) {
      for (const cat of DISCOVERY_CATEGORIES[group]) {
        assert.ok(!seen.has(cat), `category ${cat} appears in both ${seen.get(cat)} and ${group}`);
        seen.set(cat, group);
      }
    }
  });

  test('no weak "List of…" categories (they make poor cards)', () => {
    for (const group of NARRATIVE_GROUPS) {
      for (const cat of DISCOVERY_CATEGORIES[group]) {
        assert.ok(
          !/^\s*Category:List(s)? of/i.test(cat),
          `${group} lists a list-article category: ${cat}`,
        );
      }
    }
  });
});

describe('curationConfig: client/server reconciliation', () => {
  test('client rotation targets cover exactly the shared category set', () => {
    const shared = new Set<string>();
    for (const group of NARRATIVE_GROUPS) {
      for (const cat of DISCOVERY_CATEGORIES[group]) shared.add(cat);
    }
    const client = new Set(DISCOVERY_TARGETS.map((t) => t.category));
    assert.deepEqual(
      [...client].sort(),
      [...shared].sort(),
      'client DISCOVERY_TARGETS has drifted from the shared category set',
    );
    // Every target carries a group + display label consistent with the shared config.
    for (const t of DISCOVERY_TARGETS) {
      assert.ok((NARRATIVE_GROUPS as readonly string[]).includes(t.group));
      assert.equal(t.displayLabel, NARRATIVE_GROUP_DISPLAY_LABELS[t.group as (typeof NARRATIVE_GROUPS)[number]]);
    }
  });

  test('server re-exports the same shared objects', async () => {
    // Dynamic import so the test mirrors how server modules resolve it.
    const pool = await import('../server/contentPool.js');
    assert.equal(pool.NARRATIVE_GROUPS, NARRATIVE_GROUPS);
    assert.equal(pool.DISCOVERY_CATEGORIES, DISCOVERY_CATEGORIES);
    assert.equal(pool.SECTION_HEADER_HOOKS, SECTION_HEADER_HOOKS);
    const cur = await import('../src/services/curationSources.js');
    assert.equal(cur.NARRATIVE_GROUPS, NARRATIVE_GROUPS);
    assert.equal(cur.DISCOVERY_CATEGORIES, DISCOVERY_CATEGORIES);
    assert.equal(cur.SECTION_HEADER_HOOKS, SECTION_HEADER_HOOKS);
    assert.equal(cur.DISCOVERY_GROUPS, DISCOVERY_GROUPS);
    assert.equal(cur.DISCOVERY_GROUPS.length, NARRATIVE_GROUPS.length);
  });
});

describe('curationConfig: group-weighted rotation', () => {
  test('each narrative group gets an equal share of rotation hops', () => {
    __resetDiscoveryRotationForTesting();
    const calls = NARRATIVE_GROUPS.length * 8; // plenty past one full cycle
    const counts = new Map<string, number>();
    for (let i = 0; i < calls; i++) {
      const t = nextDiscoveryTarget();
      counts.set(t.group, (counts.get(t.group) ?? 0) + 1);
    }
    for (const group of NARRATIVE_GROUPS) {
      assert.equal(counts.get(group), calls / NARRATIVE_GROUPS.length, `group ${group} share drifted`);
    }
  });

  test('consecutive hops alternate groups; categories cycle within a group without repeats', () => {
    __resetDiscoveryRotationForTesting();
    const seen: string[] = [];
    for (let i = 0; i < NARRATIVE_GROUPS.length * 2; i++) {
      const t = nextDiscoveryTarget();
      seen.push(t.group);
      // Every hop is a real shared {group, category} pair.
      assert.ok(
        DISCOVERY_TARGETS.some((d) => d.group === t.group && d.category === t.category),
        `unknown target ${t.group}/${t.category}`,
      );
      assert.equal(t.displayLabel, NARRATIVE_GROUP_DISPLAY_LABELS[t.group]);
    }
    assert.deepEqual(seen, [...NARRATIVE_GROUPS, ...NARRATIVE_GROUPS]);

    // Within-group cycling: HISTORICAL_MYSTERY is picked at hops 0, 4, 8, …
    // Its categories must walk the group's list in order before repeating.
    __resetDiscoveryRotationForTesting();
    const group = NARRATIVE_GROUPS[0];
    const cats = DISCOVERY_CATEGORIES[group];
    const picked: string[] = [];
    for (let hop = 0; hop < cats.length * NARRATIVE_GROUPS.length; hop++) {
      const t = nextDiscoveryTarget();
      if (t.group === group) picked.push(t.category);
    }
    assert.deepEqual(picked, cats, 'in-group category order drifted');
  });
});

// docs/v2/v2-categories.md "New groups worth considering" (Phase 5).
test('the two new narrative groups exist with their doc labels', () => {
  assert.equal(
    NARRATIVE_GROUP_DISPLAY_LABELS.CRIME_AND_DECEPTION,
    'Crimes, Cons & Cover-ups',
  );
  assert.equal(
    NARRATIVE_GROUP_DISPLAY_LABELS.DISASTERS_AND_FAILURES,
    'Disasters & Near-Misses',
  );
});

test('CRIME_AND_DECEPTION absorbed Impostors and the literary-forgery category', () => {
  const crime = DISCOVERY_CATEGORIES.CRIME_AND_DECEPTION;
  assert.ok(crime.includes('Category:Impostors'), 'Impostors absorbed');
  assert.ok(crime.includes('Category:Literary forgeries'), 'Literary forgeries absorbed');
  // The old dead entry is gone.
  assert.ok(!DISCOVERY_CATEGORIES.CULTURAL_LORE.includes('Category:Literary hoaxes'));
  // ...and they live ONLY in the new group (no double-booking).
  for (const cat of ['Category:Impostors', 'Category:Literary forgeries']) {
    const owners = (Object.keys(DISCOVERY_CATEGORIES) as NarrativeGroup[]).filter(
      (g) => DISCOVERY_CATEGORIES[g].includes(cat),
    );
    assert.deepEqual(owners, ['CRIME_AND_DECEPTION'], `${cat} owned by exactly one group`);
  }
});

// ADR-0012: Alternate reality games joins INTERNET_FOLKLORE as the group's
// 4th category (58 → 59 discovery categories), gate stack unchanged.
test('INTERNET_FOLKLORE carries Category:Alternate reality games (ADR-0012)', () => {
  assert.ok(
    DISCOVERY_CATEGORIES.INTERNET_FOLKLORE.includes('Category:Alternate reality games'),
    'ARG category present in INTERNET_FOLKLORE',
  );
  const owners = (Object.keys(DISCOVERY_CATEGORIES) as NarrativeGroup[]).filter(
    (g) => DISCOVERY_CATEGORIES[g].includes('Category:Alternate reality games'),
  );
  assert.deepEqual(owners, ['INTERNET_FOLKLORE'], 'owned by exactly one group');
});

// ADR-0010 sensitivity rules ("maintain content sensitivity rules for this
// category"): the junk titles below were verified in INTERNET_FOLKLORE's
// categories and must be blocked at harvest; the clean samples come from the
// same categories' verified-good sample and must NOT be blocked.
test('INTERNET_FOLKLORE exclusion gate blocks junk titles and passes clean ones', () => {
  const junk = [
    'Internet addiction disorder',
    'Internet addiction camp',
    '69 (sex position)',
    'List of viral videos',
    'List of internet challenges',
    'List of viral music videos',
    'List of alternate reality games',
  ];
  for (const title of junk) {
    assert.ok(
      isTitleExcludedForGroup('INTERNET_FOLKLORE', title),
      `${title} must be excluded for INTERNET_FOLKLORE`,
    );
  }
  const clean = [
    'Alan MacMasters hoax',
    'Baidu 10 Mythical Creatures',
    'Henryk Batuta hoax',
    'Lonelygirl15',
    // ADR-0012 ARG lore samples — verified in Category:Alternate reality
    // games (2026-12-15); none matches an exclusion pattern.
    'Ben Drowned',
    'Cicada 3301',
    'Ong\'s Hat',
    'Mass disorder folklore',
    'Gambling addiction myth',
  ];
  for (const title of clean) {
    assert.ok(
      !isTitleExcludedForGroup('INTERNET_FOLKLORE', title),
      `${title} must NOT be excluded for INTERNET_FOLKLORE`,
    );
  }
  // Exclusions are group-scoped, not platform-wide: other groups keep these
  // titles (the generic recency/sensitivity filter is ADR-0009 gap #2).
  assert.ok(!isTitleExcludedForGroup('HISTORICAL_MYSTERY', 'Internet addiction disorder'));
});
