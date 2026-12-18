/**
 * story: e12s04 — the serving-groups endpoint contract.
 *
 * The route is additive and read-only (same class as /api/flags): it exposes
 * the groups the serving set can deliver RIGHT NOW, in taxonomy order, so
 * the picker's grid never offers a dead-end group. Its data path is the exact
 * expression the feed route already evaluates for `exhaustion.groupsWithCards`
 * (server/feedEngine.ts) — mirrored here, never reinvented.
 *
 * Test shape follows the repo's reality: there is no supertest harness and
 * server.ts auto-starts on import, so — per tests/auth.test.ts (direct module
 * tests) and the e12s01 precedent — the endpoint's data path is pinned at the
 * module level through the REAL pool seam (setCardsInPoolForTesting →
 * getCardsInPool → getServableGroupsWithCards), the route registration is
 * pinned on the source, and the client-side fetch contract (catalog order,
 * staleness drop, fail-open D-b) is pinned against a fetch stub.
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const { setCardsInPoolForTesting, getCardsInPool } = await import('../server/contentPool.ts');
const {
  invalidateServingIndex,
  getServableGroupsWithCards,
} = await import('../server/servingIndex.ts');
const { NARRATIVE_GROUPS } = await import('../src/data/curationConfig.ts');
const { MIN_FACTS } = await import('../server/textUtils.ts');
const { fetchServingGroups } = await import('../src/services/topicCatalog.ts');

const HM = 'HISTORICAL_MYSTERY';
const SP = 'SCIENTIFIC_PHENOMENON';

/** The e12s01 fixture shape — proven to pass the serving-candidate gates. */
function makeCard(id: string, group: string) {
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
    facts: Array.from({ length: MIN_FACTS }, (_, i) => ({
      id: `${id}_f${i}`,
      title: `Fact ${i}`,
      text: `Verified archival fact number ${i} about ${title} in the record.`,
      mediaType: 'text_dominant' as const,
    })),
    metadata: {
      curationType: 'automatic' as const,
      slotIndex: 0,
      narrativeGroup: group,
      parentCategory: undefined,
      categories: [] as string[],
    },
    addedAt: '2026-01-01T00:00:00Z',
  };
}

function setPool(cards: any[]): void {
  invalidateServingIndex();
  setCardsInPoolForTesting(cards);
}

// ============================================================================
// The route's data path — the exact expression server.ts evaluates
// ============================================================================

test('endpoint data path: taxonomy order, servable groups only', () => {
  setPool([
    makeCard('ghost1', HM),
    makeCard('ghost2', HM),
    makeCard('hoax1', SP),
  ]);
  // The route evaluates getServableGroupsWithCards(getCardsInPool()).
  const result = getServableGroupsWithCards(getCardsInPool());
  assert.deepEqual(result, [HM, SP], 'catalog order (HM precedes SP in NARRATIVE_GROUPS)');
  for (const group of result) {
    assert.ok(NARRATIVE_GROUPS.includes(group as any), `${group} is a known group`);
  }
  // Groups with zero servable cards are never offered.
  assert.ok(!result.includes('CELESTIAL_ODDITIES'));
  assert.ok(!result.includes('LOST_INGENUITY'));
});

test('endpoint data path: an out-of-taxonomy card group never reaches the wire', () => {
  setPool([makeCard('ghost1', HM), makeCard('alien', 'NOT_A_GROUP')]);
  const result = getServableGroupsWithCards(getCardsInPool());
  assert.ok(!result.includes('NOT_A_GROUP' as any));
  assert.deepEqual(result, [HM]);
});

test('endpoint data path: an empty pool serves an empty list (fail-open lives client-side)', () => {
  setPool([]);
  assert.deepEqual(getServableGroupsWithCards(getCardsInPool()), []);
});

// ============================================================================
// Route registration (source pin — server.ts auto-starts, so no HTTP import)
// ============================================================================

test('the route is registered, delegates to the pinned data path, and carries no auth', () => {
  const src = readFileSync(new URL('../server.ts', import.meta.url), 'utf8');
  const line = src
    .split('\n')
    .find((l) => l.includes("app.get('/api/topics/serving-groups'"));
  assert.ok(line, "app.get('/api/topics/serving-groups', ...) is registered");
  assert.ok(!line.includes('Auth'), 'additive route, no auth middleware (same class as /api/flags)');
  // The handler mirrors the feed route's exhaustion expression exactly.
  assert.ok(src.includes('getServableGroupsWithCards(getCardsInPool())'));
  assert.ok(src.includes('groupsWithCards'), 'response key matches the client contract');
});

// ============================================================================
// Client catalog contract (fetchServingGroups) — order, staleness, fail-open
// ============================================================================

const realFetch = globalThis.fetch;
let stub: (() => any) | null = null;
(globalThis as any).fetch = async () => {
  if (!stub) throw new Error('no stub installed');
  return stub();
};
after(() => {
  if (realFetch) (globalThis as any).fetch = realFetch;
});

function stubResponse(body: unknown, ok = true): void {
  stub = async () => ({ ok, status: ok ? 200 : 500, json: async () => body });
}

test('fetchServingGroups: normalises to catalog order, drops unknown names', async () => {
  // The server already returns catalog order; the client re-normalises so a
  // shuffled or stale response can never reorder or poison the grid.
  stubResponse({ groupsWithCards: [SP, 'NOT_A_GROUP', HM] });
  const expected = NARRATIVE_GROUPS.filter((g) => g === HM || g === SP);
  assert.deepEqual(await fetchServingGroups(), expected);
});

test('fetchServingGroups: every failure mode fails OPEN to null (decision D-b)', async () => {
  // Network error.
  stub = async () => {
    throw new Error('network down');
  };
  assert.equal(await fetchServingGroups(), null, 'network error');
  // Non-2xx.
  stubResponse({ groupsWithCards: [HM] }, false);
  assert.equal(await fetchServingGroups(), null, 'non-2xx');
  // Malformed body shapes.
  stubResponse({});
  assert.equal(await fetchServingGroups(), null, 'missing key');
  stubResponse({ groupsWithCards: 'nope' });
  assert.equal(await fetchServingGroups(), null, 'not an array');
  stubResponse(null);
  assert.equal(await fetchServingGroups(), null, 'null body');
  // Empty or all-unknown results fail open too — the picker must never be
  // blocked or emptied by a catalog problem.
  stubResponse({ groupsWithCards: [] });
  assert.equal(await fetchServingGroups(), null, 'empty catalog');
  stubResponse({ groupsWithCards: ['NOT_A_GROUP', 'ALSO_NOT'] });
  assert.equal(await fetchServingGroups(), null, 'all-unknown catalog');
});
