/**
 * e12s01 — server-side feed filtering by topic selection (ADR-0013, plan §5.2).
 *
 * Pins the serving-path contract the follow-up stories build on:
 *  - group-level and refined (canonical parent-category) filtering, applied
 *    BEFORE scoring — a filtered response can never contain a non-matching
 *    card;
 *  - D4: the shared/deep-link card bypasses the filter ONLY (fact floor,
 *    safety gate and seen/downvote exclusions still apply); Today's Topic
 *    does NOT bypass it — the pin can only come from the filtered pool;
 *  - stale-filter isolation: the batch key carries a topicFilter fingerprint
 *    and matching is per-request, so two selections never cross;
 *  - exhaustion end-state data for e12s05 (§5.7): `exhaustion.groupsWithCards`
 *    is data-driven (D11) and present only for an ACTIVE filtered feed;
 *  - unfiltered requests are byte-identical to the pre-filter feed.
 *
 * Harness: hermetic DATA_DIR/LOG_DIR + injected pool (v1GapF01 pattern).
 * `NODE_TEST_CONTEXT` suppresses generateFeed's pool-replenish side effect.
 */
import test, { after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { TopicFilter } from '../server/types.js';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'riffle-e12s01-'));
process.env.LOG_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'riffle-e12s01-logs-'));
process.env.NODE_TEST_CONTEXT = '1';

const { getArchiveStore, currentUtcDateStr } = await import('../server/archiveStore.ts');
const { setCardsInPoolForTesting } = await import('../server/contentPool.ts');
const {
  invalidateServingIndex,
  getServableGroupsWithCards,
} = await import('../server/servingIndex.ts');
const {
  generateFeed,
  isTopicFilterActive,
  matchesTopicFilter,
  topicFilterFingerprint,
  parseTopicFilter,
} = await import('../server/feedEngine.ts');
const { DISCOVERY_CATEGORIES, NARRATIVE_GROUPS } = await import('../src/data/curationConfig.ts');
const { clearUserSignalsForTesting } = await import('../server/userSignals.ts');
const { clearMetricsStoreForTesting } = await import('../server/metricsStore.ts');
const { resetFeedConfig } = await import('../src/config/feedConfig.ts');
const { MIN_FACTS } = await import('../server/textUtils.ts');

const dir = process.env.DATA_DIR!;
after(() => fs.rmSync(dir, { recursive: true, force: true }));

const NOW = Date.parse('2026-12-16T12:00:00Z');
const TODAY = currentUtcDateStr(new Date(NOW));
const LIMIT = 20;

// ── fixtures ────────────────────────────────────────────────────────────────
// Real taxonomy groups and canonical DISCOVERY_CATEGORIES names, plus the two
// real-world non-canonical parent shapes the measurement doc found:
// 'Wikipedia DYK' (source tag) and prefix-stripped names ('Ghost ships').

function makeCard(id: string, group: string, parentCategory?: string, factCount = MIN_FACTS) {
  const title = `Topic ${id}`;
  return {
    id,
    title,
    sourceUrl: `https://en.wikipedia.org/wiki/${encodeURIComponent(title)}`,
    mediaType: 'text_dominant' as const,
    hookSection: {
      title,
      rawText: `${title} is an archival discovery with verifiable records.`,
    },
    facts: Array.from({ length: factCount }, (_, i) => ({
      id: `${id}_f${i}`,
      title: `Fact ${i}`,
      text: `Verified archival fact number ${i} about ${title} in the record.`,
      mediaType: 'text_dominant' as const,
    })),
    metadata: {
      curationType: 'automatic' as const,
      slotIndex: 0,
      narrativeGroup: group,
      parentCategory,
      categories: [] as string[],
    },
    addedAt: '2026-01-01T00:00:00Z',
  };
}

/** Archive row with a stored deck — servable per the F-01/F-03 gates. */
function archiveDeckCard(id: string, title: string, group: string) {
  return {
    id,
    title,
    sourceUrl: `https://en.wikipedia.org/wiki/${encodeURIComponent(title)}`,
    mediaType: 'image' as const,
    hookSection: {
      title,
      rawText: `${title} was a thing of the past, and it is still told about today.`,
    },
    factSections: Array.from({ length: MIN_FACTS + 1 }, (_, i) => ({
      title: `Fact ${i}`,
      rawText: `Fact number ${i} about ${title}, long enough to pass every length gate in the pipeline.`,
    })),
    facts: Array.from({ length: MIN_FACTS + 1 }, (_, i) => ({
      id: `${id}_f${i}`,
      title: `Fact ${i}`,
      text: `Fact number ${i} about ${title}, long enough to pass every length gate in the pipeline.`,
      mediaType: 'text_dominant' as const,
    })),
    metadata: {
      curationType: 'automatic' as const,
      slotIndex: 0,
      narrativeGroup: group,
      categories: ['category:history'],
      safetyVerified: true,
      safetySignalsVersion: 2,
      hasImages: true,
      topicQualityScore: 82,
    },
    takeaways: ['One', 'Two', 'Three'],
  } as any;
}

function fixtureCards() {
  return [
    makeCard('ghost1', 'HISTORICAL_MYSTERY', 'Category:Ghost ships'),
    makeCard('ghost2', 'HISTORICAL_MYSTERY', 'Category:Ghost ships'),
    makeCard('phantom', 'HISTORICAL_MYSTERY', 'Category:Phantom islands'),
    makeCard('dyk', 'HISTORICAL_MYSTERY', 'Wikipedia DYK'), // non-canonical source tag
    makeCard('stripped', 'HISTORICAL_MYSTERY', 'Ghost ships'), // prefix-stripped, non-canonical
    makeCard('hoax1', 'SCIENTIFIC_PHENOMENON', 'Category:Hoaxes in science'),
    makeCard('hoax2', 'SCIENTIFIC_PHENOMENON', 'Category:Unidentified sounds'),
  ];
}

const HM_GHOST_SHIPS = 'Category:Ghost ships';
const HM_REFINED: TopicFilter = { groups: ['HISTORICAL_MYSTERY'], categories: { HISTORICAL_MYSTERY: [HM_GHOST_SHIPS] } };

function reset(cards = fixtureCards()) {
  invalidateServingIndex();
  fs.rmSync(path.join(dir, 'content-pool.json'), { force: true });
  const store = getArchiveStore();
  (store as any).byId.clear();
  (store as any).memorySlides.clear();
  (store as any).metadataById.clear();
  (store as any).dailyByDate.clear();
  setCardsInPoolForTesting(cards);
  resetFeedConfig();
  clearUserSignalsForTesting();
  clearMetricsStoreForTesting();
  return store;
}

beforeEach(() => reset());

const ids = (cards: { id: string }[]) => cards.map((c) => c.id).sort();
const servedIds = (res: { cards: { id: string }[] }) => ids(res.cards);

// ── group-level filtering ───────────────────────────────────────────────────

test('group filter: a single group returns only that group\u2019s cards', () => {
  const res = generateFeed({ limit: LIMIT, topicFilter: { groups: ['HISTORICAL_MYSTERY'] } }, NOW);
  assert.deepEqual(servedIds(res), ['dyk', 'ghost1', 'ghost2', 'phantom', 'stripped']);
  for (const card of res.cards) {
    assert.equal(card.metadata?.narrativeGroup, 'HISTORICAL_MYSTERY');
  }
});

test('group filter: multiple groups union, everything else excluded', () => {
  const res = generateFeed(
    { limit: LIMIT, topicFilter: { groups: ['HISTORICAL_MYSTERY', 'SCIENTIFIC_PHENOMENON'] } },
    NOW
  );
  assert.deepEqual(servedIds(res), ['dyk', 'ghost1', 'ghost2', 'hoax1', 'hoax2', 'phantom', 'stripped']);
});

test('group filter: a selected group with zero cards serves nothing (and reports exhaustion)', () => {
  const res = generateFeed({ limit: LIMIT, topicFilter: { groups: ['LOST_INGENUITY'] } }, NOW);
  assert.deepEqual(res.cards, []);
  assert.deepEqual(res.exhaustion?.groupsWithCards, ['HISTORICAL_MYSTERY', 'SCIENTIFIC_PHENOMENON']);
});

// ── refined filtering (canonical parent category) ───────────────────────────

test('refined filter: matches only the canonical parent-category picks', () => {
  const res = generateFeed({ limit: LIMIT, topicFilter: HM_REFINED }, NOW);
  assert.deepEqual(servedIds(res), ['ghost1', 'ghost2']);
});

test('refined filter: non-canonical parents never match, even inside the group', () => {
  // 'phantom' is canonical but not picked; 'dyk' (Wikipedia DYK) and
  // 'stripped' (Ghost ships, prefix-stripped) are non-canonical — e12s02
  // owns normalization, so the server matches exactly.
  const res = generateFeed({ limit: LIMIT, topicFilter: HM_REFINED }, NOW);
  const served = servedIds(res);
  assert.ok(!served.includes('phantom'));
  assert.ok(!served.includes('dyk'));
  assert.ok(!served.includes('stripped'));
});

test('group-level selection still includes non-canonical parents', () => {
  const res = generateFeed(
    { limit: LIMIT, topicFilter: { groups: ['HISTORICAL_MYSTERY'] } },
    NOW
  );
  assert.ok(servedIds(res).includes('dyk'), 'Wikipedia DYK parent serves under a group-level pick');
  assert.ok(servedIds(res).includes('stripped'));
});

test('stale picks (§5.1): empty or fully-unknown pick lists degrade to unrefined', () => {
  const emptyPicks = generateFeed(
    { limit: LIMIT, topicFilter: { groups: ['HISTORICAL_MYSTERY'], categories: { HISTORICAL_MYSTERY: [] } } },
    NOW
  );
  assert.deepEqual(servedIds(emptyPicks), ['dyk', 'ghost1', 'ghost2', 'phantom', 'stripped']);

  const unknownPicks = generateFeed(
    {
      limit: LIMIT,
      topicFilter: {
        groups: ['HISTORICAL_MYSTERY'],
        categories: { HISTORICAL_MYSTERY: ['Category:Nope', 'Wikipedia DYK'] },
      },
    },
    NOW
  );
  assert.deepEqual(servedIds(unknownPicks), ['dyk', 'ghost1', 'ghost2', 'phantom', 'stripped']);
});

test('matchesTopicFilter unit: group required, strict exact-match semantics', () => {
  const cards = fixtureCards();
  const byId = (id: string) => cards.find((c) => c.id === id)!;
  const ghost1 = byId('ghost1');
  const phantom = byId('phantom');
  const dyk = byId('dyk');
  const stripped = byId('stripped');
  const hoax1 = byId('hoax1');
  const groupOnly: TopicFilter = { groups: ['HISTORICAL_MYSTERY'] };

  assert.equal(matchesTopicFilter(ghost1, groupOnly), true);
  assert.equal(matchesTopicFilter(hoax1, groupOnly), false, 'unselected group');
  assert.equal(
    matchesTopicFilter({ ...ghost1, metadata: { ...ghost1.metadata, narrativeGroup: undefined } }, groupOnly),
    false,
    'a card without a group never matches'
  );

  // Refined: canonical pick exact-matches; non-canonical parents never do.
  assert.equal(matchesTopicFilter(ghost1, HM_REFINED), true);
  assert.equal(matchesTopicFilter(phantom, HM_REFINED), false, 'canonical but not picked');
  assert.equal(matchesTopicFilter(dyk, HM_REFINED), false, 'Wikipedia DYK is non-canonical');
  assert.equal(matchesTopicFilter(stripped, HM_REFINED), false, 'prefix-stripped is non-canonical');
  assert.equal(
    matchesTopicFilter(
      { ...ghost1, metadata: { ...ghost1.metadata, parentCategory: 'category:ghost ships' } },
      HM_REFINED
    ),
    false,
    'matching is case-exact'
  );

  // Unknown group in the filter: group-level works; refined picks cannot be
  // canonical for it, so the group degrades to unrefined (§5.1).
  const fake = makeCard('fake', 'INTERNET_FOLKLORE', 'Category:Memes');
  assert.equal(matchesTopicFilter(fake, { groups: ['INTERNET_FOLKLORE'] }), true);
  assert.equal(
    matchesTopicFilter(fake, {
      groups: ['INTERNET_FOLKLORE'],
      categories: { INTERNET_FOLKLORE: ['Category:Memes'] },
    }),
    true,
    'unknown group with picks degrades to unrefined'
  );
});

// ── D4: shared/deep-link bypasses the filter; Today\u2019s Topic does not ──────

test('D4: the shared/deep-link card renders even when the filter excludes it', () => {
  // 'dyk' is in an unselected group — the shared link must still render.
  const res = generateFeed(
    { limit: LIMIT, sharedTopicId: 'dyk', topicFilter: { groups: ['SCIENTIFIC_PHENOMENON'] } },
    NOW
  );
  assert.equal(res.cards[0].id, 'dyk', 'shared card takes slot 0');
  assert.equal(res.cards[0].metadata?.feedReason, 'Shared with you');
  assert.deepEqual(servedIds(res).filter((id) => id !== 'dyk'), ['hoax1', 'hoax2']);
});

test('D4: the bypass is total — a share pin survives a refined filter too', () => {
  // 'phantom' is in the selected group but not in the refined picks.
  const res = generateFeed(
    { limit: LIMIT, sharedTopicId: 'phantom', topicFilter: HM_REFINED },
    NOW
  );
  assert.equal(res.cards[0].id, 'phantom', 'shared card takes slot 0 despite the refined filter');
  assert.equal(res.cards[0].metadata?.feedReason, 'Shared with you');
  assert.deepEqual(servedIds(res).filter((id) => id !== 'phantom'), ['ghost1', 'ghost2']);
});

test('D4: the bypass skips ONLY the filter — fact floor and seen gates still apply', () => {
  // (a) a shared card below the fact floor is still dropped;
  const weak = makeCard('weak', 'HISTORICAL_MYSTERY', HM_GHOST_SHIPS, 2);
  reset([...fixtureCards(), weak]);
  const resWeak = generateFeed(
    { limit: LIMIT, sharedTopicId: 'weak', topicFilter: { groups: ['SCIENTIFIC_PHENOMENON'] } },
    NOW
  );
  assert.ok(!resWeak.cards.some((c) => c.id === 'weak'), 'fact floor is not bypassed');
  assert.deepEqual(servedIds(resWeak), ['hoax1', 'hoax2']);

  // (b) a shared card already seen this session is still dropped, even when
  // it matches the filter.
  reset();
  const resSeen = generateFeed(
    { limit: LIMIT, sharedTopicId: 'ghost1', seenIds: ['ghost1'], topicFilter: HM_REFINED },
    NOW
  );
  assert.ok(!resSeen.cards.some((c) => c.id === 'ghost1'), 'seen gate is not bypassed');
  assert.deepEqual(servedIds(resSeen), ['ghost2']);
});

test('D4: Today\u2019s Topic respects the filter — no bypass for the daily feature', () => {
  // The daily feature resolves through the archive store, so the cards must
  // be seeded there too (phase3 pattern) — the pool alone is not enough.
  const store = reset();
  store.seedArchiveForTesting(fixtureCards());

  // (a) daily feature OUTSIDE the filter: not pinned, not served.
  store.setDailyFeatureForTesting(TODAY, 'dyk');
  const resOut = generateFeed({ limit: LIMIT, topicFilter: { groups: ['SCIENTIFIC_PHENOMENON'] } }, NOW);
  assert.ok(!resOut.cards.some((c) => c.id === 'dyk'), 'an unselected Today\u2019s Topic is not served');
  assert.ok(!resOut.cards.some((c) => c.metadata?.isTodaysTopic), 'nothing is pinned as Today\u2019s Topic');
  assert.deepEqual(servedIds(resOut), ['hoax1', 'hoax2']);

  // (b) daily feature INSIDE the refined filter: pinned at slot 0.
  reset();
  const store2 = getArchiveStore();
  store2.seedArchiveForTesting(fixtureCards());
  store2.setDailyFeatureForTesting(TODAY, 'ghost1');
  const resIn = generateFeed({ limit: LIMIT, topicFilter: HM_REFINED }, NOW);
  assert.equal(resIn.cards[0].id, 'ghost1', 'a matching Today\u2019s Topic is pinned');
  assert.equal(resIn.cards[0].metadata?.isTodaysTopic, true);
  assert.equal(resIn.cards[0].metadata?.feedReason, "Today's Topic");
  assert.deepEqual(servedIds(resIn), ['ghost1', 'ghost2']);
});

// ── stale-filter isolation: batch keys + per-request matching ───────────────

test('batch-key isolation: fingerprints separate different filters, collapse equivalent ones', () => {
  const hmGhost: TopicFilter = { groups: ['HISTORICAL_MYSTERY'], categories: { HISTORICAL_MYSTERY: [HM_GHOST_SHIPS] } };
  const hmPhantom: TopicFilter = {
    groups: ['HISTORICAL_MYSTERY'],
    categories: { HISTORICAL_MYSTERY: ['Category:Phantom islands'] },
  };

  // Different selections → different keys.
  assert.notEqual(topicFilterFingerprint(hmGhost), topicFilterFingerprint(hmPhantom));
  assert.notEqual(
    topicFilterFingerprint({ groups: ['HISTORICAL_MYSTERY'] }),
    topicFilterFingerprint({ groups: ['SCIENTIFIC_PHENOMENON'] })
  );
  assert.notEqual(
    topicFilterFingerprint({ groups: ['HISTORICAL_MYSTERY'] }),
    topicFilterFingerprint(hmGhost),
    'refined and unrefined selections never share a key'
  );

  // Equivalent filters (order-independent) → identical keys.
  assert.equal(
    topicFilterFingerprint({ groups: ['HISTORICAL_MYSTERY', 'SCIENTIFIC_PHENOMENON'] }),
    topicFilterFingerprint({ groups: ['SCIENTIFIC_PHENOMENON', 'HISTORICAL_MYSTERY'] })
  );
  assert.equal(
    topicFilterFingerprint({
      groups: ['HISTORICAL_MYSTERY'],
      categories: { HISTORICAL_MYSTERY: ['b', 'a'] },
    }),
    topicFilterFingerprint({
      groups: ['HISTORICAL_MYSTERY'],
      categories: { HISTORICAL_MYSTERY: ['a', 'b'] },
    }),
    'pick order does not change the key'
  );
  assert.equal(
    topicFilterFingerprint({ groups: ['HISTORICAL_MYSTERY'], categories: { HISTORICAL_MYSTERY: [] } }),
    topicFilterFingerprint({ groups: ['HISTORICAL_MYSTERY'] }),
    'empty pick lists collapse to the unrefined key'
  );
});

test('stale-filter responses are impossible: sequential filtered requests never cross', () => {
  // Same device, same limit, no explicit batchSeed — only the filter differs.
  const resA = generateFeed({ deviceId: 'dev-1', limit: LIMIT, topicFilter: { groups: ['HISTORICAL_MYSTERY'] } }, NOW);
  assert.deepEqual(servedIds(resA), ['dyk', 'ghost1', 'ghost2', 'phantom', 'stripped']);

  const resB = generateFeed({ deviceId: 'dev-1', limit: LIMIT, topicFilter: { groups: ['SCIENTIFIC_PHENOMENON'] } }, NOW);
  assert.deepEqual(servedIds(resB), ['hoax1', 'hoax2']);
  assert.ok(!resB.cards.some((c) => c.metadata?.narrativeGroup === 'HISTORICAL_MYSTERY'));

  const resA2 = generateFeed({ deviceId: 'dev-1', limit: LIMIT, topicFilter: { groups: ['HISTORICAL_MYSTERY'] } }, NOW);
  assert.deepEqual(servedIds(resA2), ['dyk', 'ghost1', 'ghost2', 'phantom', 'stripped']);
  assert.ok(!resA2.cards.some((c) => c.metadata?.narrativeGroup === 'SCIENTIFIC_PHENOMENON'));
});

// ── exhaustion end-state data (§5.7 / e12s05) ───────────────────────────────

test('exhaustion: present when a filtered feed serves nothing, listing servable groups', () => {
  const res = generateFeed({ limit: LIMIT, topicFilter: { groups: ['CELESTIAL_ODDITIES'] } }, NOW);
  assert.deepEqual(res.cards, []);
  assert.ok(res.exhaustion, 'exhaustion data accompanies an exhausted filtered feed');
  assert.deepEqual(res.exhaustion!.groupsWithCards, ['HISTORICAL_MYSTERY', 'SCIENTIFIC_PHENOMENON']);
});

test('exhaustion: reported once every matching card has been seen this session', () => {
  const res = generateFeed(
    {
      limit: LIMIT,
      seenIds: ['ghost1', 'ghost2', 'phantom', 'dyk', 'stripped'],
      topicFilter: { groups: ['HISTORICAL_MYSTERY'] },
    },
    NOW
  );
  assert.deepEqual(res.cards, []);
  assert.deepEqual(res.exhaustion?.groupsWithCards, ['HISTORICAL_MYSTERY', 'SCIENTIFIC_PHENOMENON']);
});

test('exhaustion: groupsWithCards counts the whole serving set, archive stubs included (D11)', () => {
  const store = reset();
  // An archive-only topic for a group the pool does not cover.
  store.seedArchiveForTesting([archiveDeckCard('arch1', 'Archived Lost Craft', 'LOST_INGENUITY')]);
  invalidateServingIndex();

  const res = generateFeed({ limit: LIMIT, topicFilter: { groups: ['CELESTIAL_ODDITIES'] } }, NOW);
  assert.deepEqual(res.cards, []);
  assert.deepEqual(res.exhaustion?.groupsWithCards, [
    'HISTORICAL_MYSTERY',
    'SCIENTIFIC_PHENOMENON',
    'LOST_INGENUITY',
  ]);
  // Groups with zero serving cards are never offered as quick-add chips.
  assert.ok(!res.exhaustion!.groupsWithCards.includes('CELESTIAL_ODDITIES'));
  assert.ok(!res.exhaustion!.groupsWithCards.includes('INTERNET_FOLKLORE'));
});

test('exhaustion: getServableGroupsWithCards returns taxonomy order, servable groups only', () => {
  assert.deepEqual(getServableGroupsWithCards(fixtureCards()), [
    'HISTORICAL_MYSTERY',
    'SCIENTIFIC_PHENOMENON',
  ]);
  assert.deepEqual(getServableGroupsWithCards([]), []);
  assert.ok(
    NARRATIVE_GROUPS.includes('LOST_INGENUITY') && NARRATIVE_GROUPS.includes('CELESTIAL_ODDITIES'),
    'the two zero-card groups exist in the taxonomy'
  );
});

test('unfiltered parity: no exhaustion field, responses byte-identical in shape', () => {
  // (a) unfiltered non-empty response carries no exhaustion field;
  const res = generateFeed({ limit: LIMIT }, NOW);
  assert.ok(res.cards.length > 0);
  assert.ok(!('exhaustion' in res), 'unfiltered feeds never carry exhaustion');

  // (b) an unfiltered EMPTY response keeps today\u2019s exact shape;
  reset([]);
  const resEmpty = generateFeed({ limit: LIMIT }, NOW);
  assert.deepEqual(resEmpty.cards, []);
  assert.deepEqual(Object.keys(resEmpty).sort(), ['cards', 'stats']);

  // (c) `groups: []` (SHOW EVERYTHING, §5.7) is unfiltered: same card set.
  reset();
  const resNoFilter = generateFeed({ limit: LIMIT }, NOW);
  const resShowAll = generateFeed({ limit: LIMIT, topicFilter: { groups: [] } }, NOW);
  assert.deepEqual(servedIds(resShowAll), servedIds(resNoFilter));
  assert.ok(!('exhaustion' in resShowAll));
});

// ── route-boundary shape validation ─────────────────────────────────────────

test('parseTopicFilter: accepts well-formed filters, rejects malformed shape', () => {
  const wellFormed = {
    groups: ['HISTORICAL_MYSTERY'],
    categories: { HISTORICAL_MYSTERY: [HM_GHOST_SHIPS] },
  };
  assert.deepEqual(parseTopicFilter(wellFormed), wellFormed);
  assert.deepEqual(parseTopicFilter({ groups: [] }), { groups: [] }, 'SHOW EVERYTHING stays valid');
  assert.deepEqual(
    parseTopicFilter({ groups: ['HISTORICAL_MYSTERY', 42, null] }),
    { groups: ['HISTORICAL_MYSTERY'] },
    'non-string group entries are dropped'
  );
  assert.deepEqual(
    parseTopicFilter({ groups: ['HISTORICAL_MYSTERY'], categories: { HISTORICAL_MYSTERY: ['x', 5] } }),
    { groups: ['HISTORICAL_MYSTERY'] },
    'a malformed pick list is dropped with its group entry'
  );
  for (const bad of [undefined, null, 'nope', 42, [], {}]) {
    assert.equal(parseTopicFilter(bad), undefined, `malformed filter rejected: ${JSON.stringify(bad)}`);
  }
});

test('isTopicFilterActive: absent and empty-groups filters are inactive', () => {
  assert.equal(isTopicFilterActive(undefined), false);
  assert.equal(isTopicFilterActive({ groups: [] }), false, 'SHOW EVERYTHING is unfiltered (§5.7)');
  assert.equal(isTopicFilterActive({ groups: ['HISTORICAL_MYSTERY'] }), true);
  assert.equal(isTopicFilterActive({ groups: ['HISTORICAL_MYSTERY'], categories: {} }), true);
});

// Sanity: the fixture uses real canonical names (guards fixture drift).
test('fixture parents use real DISCOVERY_CATEGORIES names where intended', () => {
  assert.ok(DISCOVERY_CATEGORIES.HISTORICAL_MYSTERY.includes(HM_GHOST_SHIPS));
  assert.ok(DISCOVERY_CATEGORIES.SCIENTIFIC_PHENOMENON.includes('Category:Hoaxes in science'));
  assert.ok(!DISCOVERY_CATEGORIES.HISTORICAL_MYSTERY.includes('Wikipedia DYK'));
  assert.ok(!DISCOVERY_CATEGORIES.HISTORICAL_MYSTERY.includes('Ghost ships'));
});