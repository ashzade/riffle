/**
 * e12s03 — client topic-prefs store + feed wiring (ADR-0013, plan §5.1/§5.3/§5.4).
 *
 * Pins the acceptance rules of specs/epics/e12-topic-selection-personalization/
 * e12s03-client-prefs-feed-wiring.md:
 *
 *  1. Normalization (§5.1): all-picked refined lists degrade to the unrefined
 *     group; unknown group/category names are dropped; none-left → unrefined;
 *     corrupt JSON is treated as absent (never throws).
 *  2. Persistence: exact key `riffle:topic_prefs`; save→load round-trips; the
 *     monotonic version increments per save but is NEVER persisted (in-memory
 *     only; a reload resets the counter and keeps the record).
 *  3. Version race (§5.4): a slow in-flight response whose version is stale
 *     resolves `{ topics: [], rawCards: [], stale: true }`; the fresh request
 *     resolves normally.
 *  4. Abort (§5.4): saving prefs aborts the in-flight request — the stub
 *     observes the signal and the request resolves `stale: true`, NOT
 *     `networkError`.
 *  5. Suppression (D10/§5.4): overlay open → zero `/api/feed` calls (no dedup
 *     slot consumed); impressions are skipped BEFORE the dedup enqueue (a later
 *     legitimate impression in the same 3s bucket is not swallowed).
 *  6. needsTopicOnboarding: no key → true (flag ON); `{ groups: [] }` present →
 *     false; flag OFF → false.
 *  7. Flag OFF ⇒ zero behavior change: POST body carries NO `topicFilter` key
 *     (even when prefs exist in storage), dedup key behavior unchanged, saving
 *     prefs does NOT abort in-flight requests.
 *  8. Flag ON + prefs: `topicFilter` deep-equals the normalized record
 *     (incl. show-everything `{ groups: [] }` and all-picked → unrefined).
 *  9. TOPIC_PICKER_SHORT_LABELS: all 9 groups, settled values verbatim (D6).
 *
 * The localStorage + fetch shim follows the house pattern (tests/phase5.test.ts):
 * node has no DOM, so a MemoryStorage + fetch stub are installed at module load
 * and the real fetch is restored in teardown. DATA_DIR isolation comes from the
 * repo harness (scripts/run-tests.sh sets DATA_DIR=/tmp/riffle-test-data).
 */
import test, { after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

// ============================================================================
// localStorage + fetch shim (installed before any test runs; node has no DOM)
// ============================================================================

class MemoryStorage {
  private map = new Map<string, string>();
  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.map.set(key, String(value));
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
  clear(): void {
    this.map.clear();
  }
}

const memStorage = new MemoryStorage();
(globalThis as any).localStorage = memStorage;

interface PendingCall {
  url: string;
  body: Record<string, any>;
  signal?: AbortSignal;
  /** Set when the stub's abort listener observes the signal firing. */
  abortObserved: boolean;
  resolve: (value: any) => void;
  reject: (reason: any) => void;
}

let pendingCalls: PendingCall[] = [];
let fetchLog: Array<{ url: string; body: Record<string, any> }> = [];
/** When false the stub ignores abort signals — used to exercise the version
 * race branch (a response that ARRIVES after a prefs bump). */
let honorAbortSignals = true;

const realFetch = (globalThis as any).fetch?.bind(globalThis);
(globalThis as any).fetch = (url: string, init?: any) => {
  let body: Record<string, any> = {};
  try {
    body = init?.body ? JSON.parse(init.body) : {};
  } catch {
    body = {};
  }
  fetchLog.push({ url, body });

  // Telemetry and other fire-and-forget endpoints settle immediately; only
  // /api/feed calls stay controllable (pending) so race tests can hold them.
  if (url !== '/api/feed') {
    return Promise.resolve({ ok: true, status: 200, json: async () => ({}) });
  }

  return new Promise((resolve, reject) => {
    const signal: AbortSignal | undefined = init?.signal;
    const call: PendingCall = { url, body, signal, abortObserved: false, resolve, reject };
    pendingCalls.push(call);
    if (honorAbortSignals && signal) {
      if (signal.aborted) {
        call.abortObserved = true;
        reject(new DOMException('This operation was aborted', 'AbortError'));
        return;
      }
      signal.addEventListener(
        'abort',
        () => {
          call.abortObserved = true;
          reject(new DOMException('This operation was aborted', 'AbortError'));
        },
        { once: true }
      );
    }
  });
};

after(() => {
  // Restore the real fetch (house teardown pattern, tests/phase5.test.ts).
  if (realFetch) (globalThis as any).fetch = realFetch;
});

// ============================================================================
// Imports under test (all DOM access is lazy, so import order is safe)
// ============================================================================

import {
  resetFeedConfig,
  configureFeedConfig,
} from '../src/config/feedConfig.js';
import {
  loadTopicFilter,
  saveTopicFilter,
  getTopicFilterVersion,
  onTopicFilterChange,
  needsTopicOnboarding,
  setTopicOverlayOpen,
  isTopicOverlayOpen,
} from '../src/services/topicPrefs.js';
import type { TopicFilter } from '../src/services/topicPrefs.js';
import { fetchRecommendationFeed, sendMetricEvent } from '../src/services/feedService.js';
import {
  TOPIC_PICKER_SHORT_LABELS,
  NARRATIVE_GROUPS,
  DISCOVERY_CATEGORIES,
} from '../src/data/curationConfig.js';
import type { NarrativeGroup } from '../src/data/curationConfig.js';

// ============================================================================
// Helpers
// ============================================================================

const HM = 'HISTORICAL_MYSTERY';
const ALL_HM_CATEGORIES = DISCOVERY_CATEGORIES[HM];

function enableTopicOnboarding(): void {
  configureFeedConfig({ flags: { topicOnboarding: true } });
}

const feedCalls = () => fetchLog.filter((c) => c.url === '/api/feed');
const metricCalls = () => fetchLog.filter((c) => c.url === '/api/metrics/event');

function lastPending(): PendingCall {
  const call = pendingCalls[pendingCalls.length - 1];
  assert.ok(call, 'expected a pending /api/feed call');
  return call;
}

function feedResponse(cards: any[] = []) {
  return { ok: true, status: 200, json: async () => ({ cards }) };
}

beforeEach(() => {
  resetFeedConfig();
  memStorage.clear();
  setTopicOverlayOpen(false);
  fetchLog = [];
  pendingCalls = [];
  honorAbortSignals = true;
});

// ============================================================================
// 1. Normalization (§5.1) — seed raw JSON to exercise the load path directly
// ============================================================================

test('normalization: all-picked refined list degrades to the unrefined group', () => {
  memStorage.setItem(
    'riffle:topic_prefs',
    JSON.stringify({ groups: [HM], categories: { [HM]: [...ALL_HM_CATEGORIES] } })
  );
  assert.deepEqual(loadTopicFilter(), { groups: [HM] });
});

test('normalization: all groups + all categories → groups kept, no categories', () => {
  const allPicked = {
    groups: [...NARRATIVE_GROUPS],
    categories: Object.fromEntries(NARRATIVE_GROUPS.map((g) => [g, [...DISCOVERY_CATEGORIES[g]]])),
  };
  memStorage.setItem('riffle:topic_prefs', JSON.stringify(allPicked));
  assert.deepEqual(loadTopicFilter(), { groups: [...NARRATIVE_GROUPS] });
});

test('normalization: unknown group names are dropped', () => {
  memStorage.setItem(
    'riffle:topic_prefs',
    JSON.stringify({ groups: [HM, 'NOT_A_REAL_GROUP'] })
  );
  assert.deepEqual(loadTopicFilter(), { groups: [HM] });
});

test('normalization: unknown category names are dropped', () => {
  memStorage.setItem(
    'riffle:topic_prefs',
    JSON.stringify({ groups: [HM], categories: { [HM]: ['Category:Anomalies', 'Category:Not Real'] } })
  );
  assert.deepEqual(loadTopicFilter(), {
    groups: [HM],
    categories: { [HM]: ['Category:Anomalies'] },
  });
});

test('normalization: none-left after dropping unknowns → group unrefined', () => {
  memStorage.setItem(
    'riffle:topic_prefs',
    JSON.stringify({ groups: [HM], categories: { [HM]: ['Category:Not Real'] } })
  );
  assert.deepEqual(loadTopicFilter(), { groups: [HM] });
});

test('normalization: { groups: [] } show-everything record round-trips as-is', () => {
  memStorage.setItem('riffle:topic_prefs', JSON.stringify({ groups: [] }));
  assert.deepEqual(loadTopicFilter(), { groups: [] });
  assert.deepEqual(saveTopicFilter({ groups: [] }), { groups: [] });
  assert.deepEqual(loadTopicFilter(), { groups: [] });
});

test('normalization: save() normalizes before persisting', () => {
  const saved = saveTopicFilter({
    groups: [HM],
    categories: { [HM]: [...ALL_HM_CATEGORIES, 'Category:Bogus'] },
  } as TopicFilter);
  assert.deepEqual(saved, { groups: [HM] });
  assert.deepEqual(JSON.parse(memStorage.getItem('riffle:topic_prefs')!), { groups: [HM] });
  assert.deepEqual(loadTopicFilter(), { groups: [HM] });
});

test('normalization: corrupt or invalid storage never throws — treated as absent', () => {
  const corruptRaw = ['{{{not json', '"a string"', '42', 'null', '[]', '{}', '{"groups":"nope"}', '{"groups":42}'];
  for (const raw of corruptRaw) {
    memStorage.setItem('riffle:topic_prefs', raw);
    assert.equal(loadTopicFilter(), null, `raw=${raw} must load as absent`);
  }
});

test('normalization: absent key loads as null (new user)', () => {
  assert.equal(loadTopicFilter(), null);
});

// ============================================================================
// 2. Persistence — exact key, round-trip, in-memory version
// ============================================================================

test('persistence: exact key riffle:topic_prefs; stored record is the wire shape only', () => {
  const prefs: TopicFilter = { groups: [HM], categories: { [HM]: ['Category:Anomalies'] } };
  saveTopicFilter(prefs);
  assert.ok(
    memStorage.getItem('riffle:topic_prefs') !== null,
    'exact storage key must be riffle:topic_prefs'
  );
  const stored = JSON.parse(memStorage.getItem('riffle:topic_prefs')!);
  assert.deepEqual(stored, prefs);
  assert.equal('version' in stored, false, 'the monotonic version must NEVER be persisted');
});

test('persistence: save → load round-trip preserves the normalized record', () => {
  const prefs: TopicFilter = {
    groups: [HM, 'SCIENTIFIC_PHENOMENON'],
    categories: { SCIENTIFIC_PHENOMENON: ['Category:Fringe science'] },
  };
  const saved = saveTopicFilter(prefs);
  assert.deepEqual(loadTopicFilter(), saved);
  assert.deepEqual(loadTopicFilter(), prefs);
});

test('version: increments by 1 per save (in-memory counter)', () => {
  const v0 = getTopicFilterVersion();
  saveTopicFilter({ groups: [HM] });
  assert.equal(getTopicFilterVersion(), v0 + 1);
  saveTopicFilter({ groups: [] });
  assert.equal(getTopicFilterVersion(), v0 + 2);
});

let reloadNonce = 0;
test('persistence: a reload resets the version counter but keeps the record', async () => {
  saveTopicFilter({ groups: [HM] });
  saveTopicFilter({ groups: [HM, 'SCIENTIFIC_PHENOMENON'] });

  // Simulate a page reload: fresh module instance (query-string cache bust),
  // same localStorage. The version lives only in module memory, so the reloaded
  // instance starts at 0 while the persisted record survives.
  const reloaded = await import(`../src/services/topicPrefs.js?reload=${++reloadNonce}`);
  assert.equal(reloaded.getTopicFilterVersion(), 0, 'the version counter must NOT be persisted');
  assert.deepEqual(
    reloaded.loadTopicFilter(),
    { groups: [HM, 'SCIENTIFIC_PHENOMENON'] },
    'the record must survive the reload'
  );
});

test('onTopicFilterChange: subscribe fires on save; unsubscribe stops notifications', () => {
  let calls = 0;
  const unsubscribe = onTopicFilterChange(() => {
    calls += 1;
  });
  saveTopicFilter({ groups: [HM] });
  assert.equal(calls, 1);
  unsubscribe();
  saveTopicFilter({ groups: [] });
  assert.equal(calls, 1, 'unsubscribed callbacks must not fire');
});

// ============================================================================
// 3. Version race (§5.4) — stale response discarded, fresh request normal
// ============================================================================

test('version race: a slow response arriving after a prefs bump resolves stale; the fresh request resolves normally', async () => {
  enableTopicOnboarding();
  // The stub ignores abort signals so the response ARRIVES after the bump —
  // this exercises the version-check branch (the abort branch is pinned below).
  honorAbortSignals = false;

  const slow = fetchRecommendationFeed([], 10);
  const slowCall = lastPending();
  assert.equal(slowCall.url, '/api/feed');
  assert.equal('topicFilter' in slowCall.body, false, 'no prefs yet → no topicFilter in body');

  saveTopicFilter({ groups: [HM] }); // bumps the version; the abort is ignored by this stub

  slowCall.resolve(feedResponse([]));
  const slowResult = await slow;
  assert.equal(slowResult.stale, true, 'a response that arrived after the version bump must be discarded');
  assert.equal(slowResult.networkError, undefined, 'stale must not masquerade as a transport failure');
  assert.deepEqual(slowResult.topics, []);
  assert.deepEqual(slowResult.rawCards, []);

  // The fresh request (new filter → new dedup key) resolves normally.
  const fresh = fetchRecommendationFeed([], 10);
  const freshCall = lastPending();
  assert.deepEqual(freshCall.body.topicFilter, { groups: [HM] });
  freshCall.resolve(feedResponse([]));
  const freshResult = await fresh;
  assert.equal(freshResult.stale, undefined, 'the fresh request must NOT be stale');
  assert.equal(freshResult.networkError, undefined);
});

// ============================================================================
// 4. Abort (§5.4) — prefs change aborts in-flight; resolves stale, not networkError
// ============================================================================

test('abort: saving prefs aborts the in-flight fetch; it resolves stale, NOT networkError', async () => {
  enableTopicOnboarding();
  // honorAbortSignals stays true — the stub honors the signal like real fetch.

  const inFlight = fetchRecommendationFeed([], 10);
  const call = lastPending();

  saveTopicFilter({ groups: [HM] });

  const result = await inFlight;
  assert.equal(call.abortObserved, true, 'the stub must observe the abort signal');
  assert.equal(result.stale, true, 'a prefs-change abort must resolve as stale');
  assert.equal(result.networkError, undefined, 'a prefs-change abort must NEVER surface as networkError');
  assert.deepEqual(result.topics, []);
  assert.deepEqual(result.rawCards, []);
});

// ============================================================================
// 5. Suppression (D10/§5.4) — overlay open → no fetch, no impressions
// ============================================================================

test('suppression: overlay open → zero /api/feed calls; result carries the suppressed marker', async () => {
  enableTopicOnboarding();
  setTopicOverlayOpen(true);
  assert.equal(isTopicOverlayOpen(), true);

  const result = await fetchRecommendationFeed([], 10);
  assert.deepEqual(result, { topics: [], rawCards: [], suppressed: true });
  assert.equal(feedCalls().length, 0, 'no network call may be made while the overlay is open');

  // No dedup registration either: a second call is suppressed the same way.
  const second = await fetchRecommendationFeed([], 10);
  assert.equal(second.suppressed, true);
  assert.equal(feedCalls().length, 0);
});

test('suppression: impression while the overlay is open is skipped AND not enqueued', async () => {
  enableTopicOnboarding();
  setTopicOverlayOpen(true);

  await sendMetricEvent('card_suppressed', 'impression', 5000);
  assert.equal(metricCalls().length, 0, 'no impression may be dispatched while the overlay is open');

  // Not enqueued: after the overlay closes, the SAME card+event in the same
  // 3s dedup bucket must still dispatch (a swallowed enqueue would block it).
  setTopicOverlayOpen(false);
  await sendMetricEvent('card_suppressed', 'impression', 5000);
  assert.equal(metricCalls().length, 1, 'the skipped impression must not consume the dedup slot');

  // Swipes are NOT suppressed by this rule (e12s04 owns the structural rule).
  await sendMetricEvent('card_suppressed', 'swipe');
  assert.equal(metricCalls().length, 2);
});

test('suppression: flag OFF never suppresses — fetch proceeds with the overlay open', async () => {
  // Flag stays OFF (resetFeedConfig default from beforeEach).
  setTopicOverlayOpen(true);

  const result = fetchRecommendationFeed([], 10);
  const call = lastPending();
  call.resolve(feedResponse([]));
  const settled = await result;
  assert.equal(settled.suppressed, undefined);
  assert.equal(feedCalls().length, 1, 'flag OFF must never suppress the fetch');
});

// ============================================================================
// 6. needsTopicOnboarding — the single gate e12s04 must consult
// ============================================================================

test('needsTopicOnboarding: no key → true (flag ON); { groups: [] } present → false; flag OFF → false', () => {
  enableTopicOnboarding();
  assert.equal(needsTopicOnboarding(), true, 'a new user (no key) needs onboarding');

  // SKIP writes { groups: [] } → the key exists → never re-prompted (§5.5.3).
  saveTopicFilter({ groups: [] });
  assert.equal(needsTopicOnboarding(), false, 'a SKIPped user must never be re-prompted');

  // Flag OFF → always false, even with no key at all.
  resetFeedConfig();
  memStorage.clear();
  assert.equal(needsTopicOnboarding(), false, 'flag OFF disables onboarding entirely');

  // Corrupt storage loads as absent → onboarding is needed again (fail-safe).
  enableTopicOnboarding();
  memStorage.setItem('riffle:topic_prefs', '{{{corrupt');
  assert.equal(needsTopicOnboarding(), true);
});

// ============================================================================
// 7. Flag OFF ⇒ zero behavior change
// ============================================================================

test('flag OFF: POST body carries NO topicFilter key even when prefs exist in storage', async () => {
  // Prefs exist in storage (e.g. written while the flag was ON, or by SKIP).
  memStorage.setItem('riffle:topic_prefs', JSON.stringify({ groups: [HM] }));
  // Flag stays OFF.

  const result = fetchRecommendationFeed([], 10);
  const call = lastPending();
  assert.equal('topicFilter' in call.body, false, 'flag OFF must not add topicFilter to the body');
  call.resolve(feedResponse([]));
  const settled = await result;
  assert.equal(settled.stale, undefined, 'flag OFF requests must never resolve stale');
  assert.equal(settled.suppressed, undefined);
});

test('flag OFF: dedup key behavior unchanged — identical concurrent requests share one call', async () => {
  const first = fetchRecommendationFeed(['seen_a'], 10);
  const second = fetchRecommendationFeed(['seen_a'], 10);
  assert.equal(feedCalls().length, 1, 'identical requests must still dedup to one network call');
  const call = lastPending();
  call.resolve(feedResponse([]));
  await Promise.all([first, second]);
  assert.equal(feedCalls().length, 1);
});

test('flag OFF: saving prefs does NOT abort in-flight requests', async () => {
  const inFlight = fetchRecommendationFeed([], 10);
  const call = lastPending();

  saveTopicFilter({ groups: [HM] }); // flag OFF → the feedService gate must not abort

  assert.equal(call.abortObserved, false, 'flag OFF must never abort in-flight requests');
  call.resolve(feedResponse([]));
  const result = await inFlight;
  assert.equal(result.stale, undefined, 'flag OFF requests must never resolve stale');
  assert.equal(result.networkError, undefined);
});

// ============================================================================
// 8. Flag ON + prefs present — body.topicFilter deep-equals the normalized record
// ============================================================================

test('flag ON + prefs present: body.topicFilter deep-equals the normalized record', async () => {
  enableTopicOnboarding();
  const prefs: TopicFilter = {
    groups: [HM, 'SCIENTIFIC_PHENOMENON'],
    categories: { SCIENTIFIC_PHENOMENON: ['Category:Fringe science', 'Category:Hoaxes in science'] },
  };
  saveTopicFilter(prefs);

  const result = fetchRecommendationFeed([], 10);
  const call = lastPending();
  assert.deepEqual(call.body.topicFilter, prefs);
  call.resolve(feedResponse([]));
  await result;
});

test('flag ON: show-everything prefs put { groups: [] } on the wire (server-side unfiltered)', async () => {
  enableTopicOnboarding();
  saveTopicFilter({ groups: [] }); // SKIP record (§5.5.3, D8)

  const result = fetchRecommendationFeed([], 10);
  const call = lastPending();
  assert.deepEqual(call.body.topicFilter, { groups: [] });
  assert.equal(call.body.topicFilter.groups.length, 0, 'empty groups = server leaves the feed byte-identical');
  call.resolve(feedResponse([]));
  await result;
});

test('flag ON: all-picked refined prefs ship the unrefined group record (no frozen category list)', async () => {
  enableTopicOnboarding();
  saveTopicFilter({
    groups: [HM],
    categories: { [HM]: [...ALL_HM_CATEGORIES] },
  });

  const result = fetchRecommendationFeed([], 10);
  const call = lastPending();
  assert.deepEqual(call.body.topicFilter, { groups: [HM] }, 'all-picked must ship as the unrefined group (§5.1)');
  call.resolve(feedResponse([]));
  await result;
});

// ============================================================================
// 9. TOPIC_PICKER_SHORT_LABELS — settled values verbatim (ADR-0013 D6)
// ============================================================================

test('TOPIC_PICKER_SHORT_LABELS: all 9 groups, settled values verbatim', () => {
  // The Record<NarrativeGroup, string> annotation is the exhaustiveness pin:
  // a missing or extra group is a type error here, not just a test failure.
  const expected: Record<NarrativeGroup, string> = {
    HISTORICAL_MYSTERY: 'Historical Mysteries',
    SCIENTIFIC_PHENOMENON: 'Science Oddities',
    BIOGRAPHICAL_INTRIGUE: 'Biographical Intrigue',
    CULTURAL_LORE: 'Myths & Lore',
    CRIME_AND_DECEPTION: 'Crimes & Cons',
    DISASTERS_AND_FAILURES: 'Disasters & Failures',
    LOST_INGENUITY: 'Lost Ingenuity',
    CELESTIAL_ODDITIES: 'Cosmic Oddities',
    INTERNET_FOLKLORE: 'Internet Folklore',
  };
  assert.deepEqual(TOPIC_PICKER_SHORT_LABELS, expected);
  assert.deepEqual(Object.keys(TOPIC_PICKER_SHORT_LABELS).sort(), [...NARRATIVE_GROUPS].sort());
});