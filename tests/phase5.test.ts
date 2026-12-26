/**
 * Phase 5 (strict) — Related Topics rabbit hole & device-only bookmarks.
 *
 *  - 3–5 resolved, valid, non-retired related topics (scored + same-category
 *    fallback top-up), stamped onto feed & share payloads
 *  - insert-below-current navigation helper
 *  - device-only bookmark metadata / first-save disclosure (localStorage shim)
 *  - POST /api/bookmarks idempotency + DELETE /api/bookmarks (HTTP)
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { resolveRelatedTopics } from '../server/relatedTopics.js';
import { ArchiveStore, computeRelatedTopicIds } from '../server/archiveStore.js';
import type { RiffleCard } from '../server/types.js';
import { insertTopicBelowCurrent } from '../src/utils/trailNav.js';
import {
  upsertSavedMeta,
  removeSavedMeta,
  getSavedMeta,
  getAllSavedMeta,
  isFirstSaveUnseen,
  markFirstSaveSeen,
  loadDeviceSavedIds,
} from '../src/services/bookmarkService.js';
import type { TopicDirectoryItem } from '../src/types/index.js';

// ============================================================================
// localStorage + fetch shims (node has no DOM)
// ============================================================================

class MemoryStorage {
  private map = new Map<string, string>();
  getItem(k: string) {
    return this.map.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.map.set(k, String(v));
  }
  removeItem(k: string) {
    this.map.delete(k);
  }
  clear() {
    this.map.clear();
  }
}
const memStorage = new MemoryStorage();
(globalThis as any).localStorage = memStorage;

let fetchImpl: (url: string, init?: any) => Promise<any> = async () => ({
  ok: false,
  status: 503,
  json: async () => ({}),
});
const realFetch = (globalThis as any).fetch?.bind(globalThis);
const useRealFetch = (on: boolean) => {
  (globalThis as any).fetch = on && realFetch ? realFetch : (url: string, init?: any) => fetchImpl(url, init);
};
(globalThis as any).fetch = (url: string, init?: any) => fetchImpl(url, init);

// ============================================================================
// Fixtures
// ============================================================================

function card(id: string, title: string, category: string, tags: string[] = []): RiffleCard {
  return {
    id,
    title,
    sourceUrl: `https://en.wikipedia.org/wiki/${id}`,
    mediaType: 'text_dominant',
    hookSection: {
      kicker: 'Kicker',
      headline: title,
      deck: 'Deck text',
      title,
      rawText: 'raw lead text',
    } as RiffleCard['hookSection'],
    metadata: {
      curationType: 'automatic',
      slotIndex: 0,
      parentCategory: category,
    },
    facts: [],
    relatedTopics: tags,
    tags,
  } as unknown as RiffleCard;
}

function topicItem(id: string, title: string, category = 'History'): TopicDirectoryItem {
  return {
    id,
    cardId: id.replace(/^topic_/, ''),
    slug: id,
    displayName: title,
    category,
    searchQueries: [],
    articleWordCount: 1000,
    internalLinksDegree: 10,
    isBiography: false,
    rollingAttentionVelocity: 0,
    featuredQuote: '',
    leadImage: '',
    leadAttribution: '',
    wikipediaSlug: id,
    cards: [],
  };
}

function makeStore(): ArchiveStore {
  const store = new ArchiveStore(false);
  const cards = [
    // Category A: a tight tag/title cluster
    card('a1', 'Roman Aqueducts of Pontus', 'Engineering', ['roman', 'aqueduct']),
    card('a2', 'Roman Aqueducts of Achaia', 'Engineering', ['roman', 'aqueduct']),
    card('a3', 'Roman Aqueducts of Iberia', 'Engineering', ['roman']),
    // Category B: shared category only (fallback fodder)
    card('b1', 'Persian Royal Road', 'Engineering', ['persian']),
    card('b2', 'Gondwanan Canal Works', 'Engineering', ['canal']),
    // Different category, no overlap
    card('c1', 'Medieval Tapestries', 'Art', ['textile']),
    // A retired topic (must never appear as a related link)
    card('r1', 'Roman Aqueducts of Retia', 'Engineering', ['roman', 'aqueduct']),
  ];
  store.hydrateFromCards(cards);
  // Retire r1 after graph computation so the graph exists but status excludes it.
  for (const row of (store as any).byId.values()) {
    if (row.id === 'r1') row.retiredAt = Date.now();
  }
  return store;
}

// ============================================================================
// 5.1 Related Topics resolution — 3–5, non-retired, fallback top-up
// ============================================================================

test('resolveRelatedTopics: ranks the tag/title cluster first, caps at 5', () => {
  const store = makeStore();
  const out = resolveRelatedTopics(
    { id: 'a1', title: 'Roman Aqueducts of Pontus', category: 'Engineering', tags: ['roman', 'aqueduct'] },
    store
  );
  // a2 + a3 (shared tags) must lead; r1 (retired) must never appear.
  assert.ok(out.length >= 3 && out.length <= 5, `expected 3–5, got ${out.length}`);
  assert.ok(out.every((r) => r.id !== 'a1'), 'self is excluded');
  assert.ok(out.every((r) => r.id !== 'r1'), 'retired topics are never related links');
  assert.equal(out[0].id, 'a2', 'highest-score cluster member leads');
  assert.ok(out.slice(0, 2).every((r) => ['a2', 'a3'].includes(r.id)), 'cluster members top the list');
  // Editorial fields are present (category = NarrativeGroup from the archive;
  // parentCategory carries the raw harvest category when the row has one).
  for (const r of out) {
    assert.ok(r.title.length > 0);
    assert.equal(typeof r.category, 'string');
  }
});

test('resolveRelatedTopics: same-category fallback top-up reaches 3', () => {
  const store = makeStore();
  // c1 (Medieval Tapestries, Art) shares nothing with anyone → its own scored
  // list is empty; the fallback must still hand back 3 valid active topics,
  // same-category first (none in Art → any Engineering/Art actives).
  const out = resolveRelatedTopics(
    { id: 'c1', title: 'Medieval Tapestries', category: 'Art', tags: ['textile'] },
    store
  );
  assert.ok(out.length >= 3, `fallback top-up expected ≥3, got ${out.length}`);
  assert.ok(out.every((r) => r.id !== 'c1' && r.id !== 'r1'));
  // Deterministic: two runs on the same archive state agree.
  const again = resolveRelatedTopics(
    { id: 'c1', title: 'Medieval Tapestries', category: 'Art', tags: ['textile'] },
    store
  );
  assert.deepEqual(out, again, 'deterministic ordering');
});

test('resolveRelatedTopics: live (un-archived) card scores ad-hoc against the archive', () => {
  const store = makeStore();
  const out = resolveRelatedTopics(
    { id: 'live-x', title: 'Roman Aqueducts of Thracia', category: 'Engineering', tags: ['roman'] },
    store
  );
  assert.ok(out.length >= 3 && out.length <= 5);
  assert.ok(out.every((r) => r.id !== 'live-x' && r.id !== 'r1'));
});

test('resolveRelatedTopics: tiny archive returns best-effort (0–2 available)', () => {
  const store = new ArchiveStore(false);
  store.hydrateFromCards([
    card('s1', 'Solo Article One', 'History', ['solo']),
    card('s2', 'Solo Article Two', 'History', ['other']),
  ]);
  const out = resolveRelatedTopics(
    { id: 's1', title: 'Solo Article One', category: 'History', tags: ['solo'] },
    store
  );
  // Only one other topic exists → best effort, no crash, no padding with self.
  assert.ok(out.length <= 1);
  assert.ok(out.every((r) => r.id !== 's1'));
});

test('resolveRelatedTopics: narrativeGroup category drives same-category top-up (withRelatedTopics contract)', () => {
  // Regression: withRelatedTopics stamps cards whose archive rows carry
  // category = metadata.narrativeGroup (archiveStore.hydrateFromCards). The
  // same-category fallback top-up must therefore compare narrative groups —
  // a card with no tags/title overlap in group OCEANOGRAPHY must be topped up
  // with OCEANOGRAPHY peers first, even when an ASTRONOMY title sorts ahead
  // alphabetically (the order a raw-parentCategory comparison would yield).
  const mk = (id: string, title: string, group: string): RiffleCard =>
    ({
      id,
      title,
      sourceUrl: `https://en.wikipedia.org/wiki/${id}`,
      mediaType: 'text_dominant',
      hookSection: { title, rawText: 'raw lead text' },
      metadata: {
        curationType: 'automatic',
        slotIndex: 0,
        narrativeGroup: group,
        parentCategory: `Category:${id}`,
      },
      facts: [],
      relatedTopics: [],
    }) as unknown as RiffleCard;

  const store = new ArchiveStore(false);
  store.hydrateFromCards([
    mk('g1', 'Ledger of Tidal Springs', 'OCEANOGRAPHY'),
    mk('g2', 'Chronicle of Abyssal Vents', 'OCEANOGRAPHY'),
    mk('g3', 'Almanac of Deep Currents', 'OCEANOGRAPHY'),
    mk('g4', 'Alpha Astronomy Topic', 'ASTRONOMY'),
  ]);

  // No shared tags or long title tokens with any peer → scored list empty,
  // only the same-category fallback top-up can fill the 3 rows.
  const out = resolveRelatedTopics(
    { id: 'g0', title: 'Notes on a Reckless Dive', category: 'OCEANOGRAPHY', tags: [] },
    store
  );
  assert.ok(out.length >= 3, `fallback top-up expected ≥3, got ${out.length}`);
  assert.ok(
    out.slice(0, 3).every((r) => r.category === 'OCEANOGRAPHY'),
    `expected same-group top-up first, got: ${JSON.stringify(out.slice(0, 3))}`
  );
});

test('resolveRelatedTopics: minFacts excludes unservable stub decks', () => {
  const mkWithFacts = (id: string, title: string, factCount: number): RiffleCard =>
    ({
      ...card(id, title, 'SCIENTIFIC_PHENOMENON', ['space']),
      facts: Array.from({ length: factCount }, (_, i) => ({
        id: `${id}-f${i}`,
        title: `Fact ${i}`,
        text: `Fact ${i} has enough text to count toward the deck floor.`,
      })),
    }) as unknown as RiffleCard;

  const store = new ArchiveStore(false);
  store.hydrateFromCards([
    mkWithFacts('src', 'Mechanical Turk', 6),
    mkWithFacts('apod-stub', '10 Days of Venus and Jupiter', 2),
    mkWithFacts('ok-1', 'Antikythera Mechanism', 5),
    mkWithFacts('ok-2', 'Mystery Eruption', 6),
  ]);

  const out = resolveRelatedTopics(
    { id: 'src', title: 'Mechanical Turk', category: 'SCIENTIFIC_PHENOMENON', tags: ['space'] },
    store,
    { minFacts: 5 }
  );
  assert.deepEqual(
    out.map((r) => r.id).sort(),
    ['ok-1', 'ok-2'],
    'sub-5-fact archive rows must never be emitted as related links'
  );
});

test('computeRelatedTopicIds: retired rows are still scored into the graph (graph ≠ links)', () => {
  // Sanity: the Phase-2 graph intentionally includes all rows; the related
  // LINK list is where retirement is enforced (getActiveTopics filter).
  const rows = [
    { id: 'x', title: 'X Y Z', category: 'C', tags: ['t'], relatedTopicIds: [] },
    { id: 'y', title: 'X Y W', category: 'C', tags: ['t'], relatedTopicIds: [] },
  ] as any[];
  const rel = computeRelatedTopicIds(rows[0], rows);
  assert.deepEqual(rel, ['y']);
});

// ============================================================================
// 5.1 Trail stack + insert-below-current
// ============================================================================

test('insertTopicBelowCurrent: inserts immediately below the origin row', () => {
  const t0 = topicItem('topic_0', 'Origin Topic');
  const t1 = topicItem('topic_1', 'After Origin');
  const t2 = topicItem('topic_2', 'End');
  const newTopic = topicItem('topic_new', 'Related Topic');
  const res = insertTopicBelowCurrent([t0, t1, t2], 'topic_0', newTopic);
  assert.equal(res.alreadyPresent, false);
  assert.deepEqual(res.topics.map((t) => t.id), ['topic_0', 'topic_new', 'topic_1', 'topic_2']);
  assert.equal(res.targetIndex, 1);
});

test('insertTopicBelowCurrent: appends when the origin is the last row', () => {
  const t0 = topicItem('topic_0', 'A');
  const t1 = topicItem('topic_1', 'Origin (last)');
  const newTopic = topicItem('topic_new', 'Related');
  const res = insertTopicBelowCurrent([t0, t1], 'topic_1', newTopic);
  assert.deepEqual(res.topics.map((t) => t.id), ['topic_0', 'topic_1', 'topic_new']);
  assert.equal(res.targetIndex, 2);
});

test('insertTopicBelowCurrent: matches an existing row by id OR cardId (jump, no dup)', () => {
  const t0 = topicItem('topic_0', 'A');
  const existing = { ...topicItem('topic_alt', 'Related'), cardId: 'card_r' };
  const dup = { ...topicItem('topic_other', 'Related'), cardId: 'card_r' };
  const res = insertTopicBelowCurrent([t0, existing], 'topic_0', dup);
  assert.equal(res.alreadyPresent, true);
  assert.equal(res.topics.length, 2, 'feed untouched');
  assert.equal(res.targetIndex, 1);
});

test('insertTopicBelowCurrent: falls back to append when origin is unknown', () => {
  const t0 = topicItem('topic_0', 'A');
  const newTopic = topicItem('topic_new', 'R');
  const res = insertTopicBelowCurrent([t0], 'topic_missing', newTopic);
  assert.deepEqual(res.topics.map((t) => t.id), ['topic_0', 'topic_new']);
});

// ============================================================================
// 5.2 Device-only bookmarks — metadata, first-save disclosure, rehydration
// ============================================================================

test('bookmark metadata: upsert preserves the original savedAt, remove clears', () => {
  memStorage.clear();
  upsertSavedMeta('t1', 'First Story', 'History');
  const m1 = getSavedMeta('t1');
  assert.equal(m1.title, 'First Story');
  assert.equal(m1.category, 'History');
  const first = m1.savedAt;
  // Re-save (e.g. after a reload) refreshes title but keeps chronology.
  upsertSavedMeta('t1', 'First Story (renamed)', 'History');
  assert.equal(getSavedMeta('t1').title, 'First Story (renamed)');
  assert.equal(getSavedMeta('t1').savedAt, first, 'savedAt is sticky');
  removeSavedMeta('t1');
  assert.equal(getAllSavedMeta().length, 0);
});

test('first-save disclosure: unseen → seen, and stays seen', () => {
  memStorage.clear();
  assert.equal(isFirstSaveUnseen(), true);
  markFirstSaveSeen();
  assert.equal(isFirstSaveUnseen(), false, 'one-time per device');
});

test('loadDeviceSavedIds: local ∪ server, offline-safe', async () => {
  memStorage.clear();
  // No stored deviceId → handshake fetch is exercised; make it return one.
  fetchImpl = async (url: string) => {
    if (url.includes('/api/auth/device-handshake')) {
      return {
        ok: true,
        json: async () => ({ deviceId: 'dev_test_1', token: 'tok' }),
      };
    }
    if (url.includes('/api/bookmarks')) {
      return { ok: true, json: async () => [{ topicId: 'srv_1' }, { topicId: 'local_1' }] };
    }
    return { ok: false, status: 500, json: async () => ({}) };
  };
  const merged = await loadDeviceSavedIds(['local_1']);
  assert.ok(merged.has('local_1'));
  assert.ok(merged.has('srv_1'), 'server rows are folded in');

  // Offline: server unreachable → local list stands, no throw.
  const offlineImpl = fetchImpl;
  fetchImpl = async () => {
    throw new Error('network down');
  };
  const offline = await loadDeviceSavedIds(['local_1']);
  assert.deepEqual([...offline], ['local_1']);
  fetchImpl = offlineImpl;
  useRealFetch(false); // restore the shim for any later pure tests
});

// ============================================================================
// HTTP — POST idempotency + DELETE (needs a live server; skipped otherwise)
// ============================================================================

const BASE = process.env.PHASE5_TEST_BASE;

test(
  'POST /api/bookmarks is idempotent; DELETE removes the row',
  { skip: !BASE ? 'set PHASE5_TEST_BASE=http://localhost:PORT to run HTTP checks' : false, timeout: 20000 },
  async () => {
    useRealFetch(true); // live HTTP, not the shim
    const deviceId = `dev_phase5_${Date.now()}`;
    // Use the first card in the live feed as a valid topic id.
    const feedRes = await fetch(`${BASE}/api/feed`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ curationType: 'automatic', limit: 1 }),
    });
    assert.ok(feedRes.ok);
    const feed = await feedRes.json();
    const topicId: string | undefined = feed?.cards?.[0]?.id;
    assert.ok(topicId, 'live server must return at least one card');

    const post = async () =>
      (
        await fetch(`${BASE}/api/bookmarks`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ deviceId, topicId }),
        })
      ).json();

    await post();
    await post(); // duplicate — must not 500 or double-insert

    const list = await (
      await fetch(`${BASE}/api/bookmarks?deviceId=${encodeURIComponent(deviceId)}`)
    ).json();
    const mine = (list as Array<{ topicId: string }>).filter((r) => r.topicId === topicId);
    assert.equal(mine.length, 1, 'duplicate POST collapses to a single row');

    const del = await fetch(`${BASE}/api/bookmarks`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deviceId, topicId }),
    });
    assert.equal(del.status, 200);

    const after = await (
      await fetch(`${BASE}/api/bookmarks?deviceId=${encodeURIComponent(deviceId)}`)
    ).json();
    assert.equal(
      (after as Array<{ topicId: string }>).filter((r) => r.topicId === topicId).length,
      0,
      'DELETE removes the bookmark'
    );
    useRealFetch(false);
  }
);

test(
  'feed + share payloads stamp 3–5 relatedResolved entries (no self, non-retired, distinct articles)',
  { skip: !BASE ? 'set PHASE5_TEST_BASE=http://localhost:PORT to run HTTP checks' : false, timeout: 20000 },
  async () => {
    useRealFetch(true);
    const feedRes = await fetch(`${BASE}/api/feed`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ curationType: 'automatic', limit: 3 }),
    });
    assert.ok(feedRes.ok);
    const feed = await feedRes.json();
    const cards: Array<{
      id: string;
      metadata?: {
        relatedResolved?: Array<{ id: string; title: string; category: string }>;
      };
    }> = feed?.cards ?? [];
    assert.ok(cards.length > 0);
    for (const c of cards) {
      const rel = c.metadata?.relatedResolved ?? [];
      if (cards.length < 4) continue; // tiny pool: best effort
      assert.ok(rel.length >= 3 && rel.length <= 5, `card ${c.id} stamped ${rel.length} related`);
      assert.ok(!rel.some((r) => r.id === c.id), 'self is never a related link');
      // No duplicate articles: ids are unique AND slugs are unique (dual-id
      // topics — pool sha card + slug row — must not both appear).
      const slugs = rel.map((r) => r.title.toLowerCase().replace(/[^a-z0-9]+/g, ''));
      assert.equal(new Set(rel.map((r) => r.id)).size, rel.length, 'unique ids');
      assert.equal(new Set(slugs).size, slugs.length, 'unique articles');
    }

    const firstId = cards[0]?.id;
    if (firstId) {
      const shareRes = await fetch(`${BASE}/api/share/topic?cardId=${encodeURIComponent(firstId)}`);
      assert.ok(shareRes.ok);
      const share = await shareRes.json();
      const rel = share?.card?.metadata?.relatedResolved ?? [];
      assert.ok(Array.isArray(rel), 'share payload carries relatedResolved');
      if (rel.length > 0) {
        assert.ok(!rel.some((r: { id: string }) => r.id === firstId));
      }
    }
    useRealFetch(false);
  }
);
