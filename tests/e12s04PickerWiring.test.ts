/**
 * story: e12s04 — wiring pins (house pattern: tests/noDragSurface.test.ts and
 * tests/endOfDeckHonesty.test.ts — source reads, because the repo has no DOM
 * harness and App.tsx cannot be imported without a full client boot).
 *
 * The acceptance rule these pins carry: "No /api/feed fetch or impression
 * while open — wire setTopicOverlayOpen(true/false) around the lifecycle."
 * The suppression machinery itself is landed (e12s03) and behaviourally
 * pinned there; these pins prove e12s04 OPENS and CLOSES the suppression
 * window at exactly the right moments and in the right ORDER:
 *
 *  - D10 ordering on open: setTopicOverlayOpen(true) BEFORE the picker can
 *    trigger any fetch (feedService checks isTopicOverlayOpen() at call
 *    time), and the picker opens only on a true first run.
 *  - D10 ordering on close: setTopicOverlayOpen(false) BEFORE saveTopicFilter
 *    so the prefs subscription's force-refetch is not suppressed.
 *  - D-f: the visible feed clears on done — pre-filter cards never linger
 *    under the post-filter refetch.
 *  - The top-up path (handleLoadMoreTopics) is gated while the overlay is
 *    open AND while a topic filter is active — the discovery/random
 *    top-ups are client-side Wikipedia calls with no narrativeGroup
 *    metadata and would pollute a filtered feed.
 *  - D-g: both telemetry emitters fire from the lifecycle handlers.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const APP_SRC = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');

/** Extract the source between two anchors (inclusive of the start anchor). */
function slice(from: string, to: string): string {
  const i = APP_SRC.indexOf(from);
  assert.ok(i >= 0, `missing anchor: ${from}`);
  const j = APP_SRC.indexOf(to, i + from.length);
  assert.ok(j > i, `missing end anchor: ${to}`);
  return APP_SRC.slice(i, j);
}

// ============================================================================
// Imports — the wiring consumes the landed APIs, it never reimplements them
// ============================================================================

test('App imports the landed topic APIs and the e12s04 modules', () => {
  const imports = slice('import {', "from './services/topicCatalog';");
  // The e12s03 lifecycle + state APIs (landed, consumed — never patched).
  for (const name of [
    'onTopicFilterChange',
    'loadTopicFilter',
    'saveTopicFilter',
    'needsTopicOnboarding',
    'setTopicOverlayOpen',
    'isTopicOverlayOpen',
  ]) {
    assert.ok(
      new RegExp(`\\b${name}\\b`).test(imports),
      `App imports ${name} from topicPrefs`
    );
  }
  assert.ok(APP_SRC.includes("import { TopicPicker } from './components/TopicPicker'"));
  assert.ok(APP_SRC.includes("import { deriveTelemetryPayload } from './services/topicPickerState'"));
});

// ============================================================================
// Open path — handleOnboardingComplete (D10 ordering + first-run gate)
// ============================================================================

test('onboarding complete: first-run gate, D10 ordering, telemetry, catalog fetch', () => {
  const handler = slice('const handleOnboardingComplete', 'const handleTopicPickerDone');
  // First-run gate: the intro actually showed this session AND the prefs key
  // is still absent. Repeat visitors and deep links (no intro) never see it.
  assert.ok(handler.includes('introShowedThisSessionRef.current'));
  assert.ok(handler.includes('needsTopicOnboarding()'));
  assert.ok(
    /if \(!introShowedThisSessionRef\.current \|\| !needsTopicOnboarding\(\)\) return;/.test(handler),
    'both gates guard the open path'
  );
  // D10: the suppression window opens BEFORE the picker can trigger any
  // fetch — order is the contract, not a style preference.
  const overlayAt = handler.indexOf('setTopicOverlayOpen(true)');
  const pickerAt = handler.indexOf('setTopicPickerOpen(true)');
  assert.ok(overlayAt >= 0, 'the overlay suppression opens');
  assert.ok(pickerAt >= 0, 'the picker opens');
  assert.ok(overlayAt < pickerAt, 'setTopicOverlayOpen(true) precedes setTopicPickerOpen(true)');
  // D-g telemetry + D11 data-driven grid.
  assert.ok(handler.includes("recordTopicPickerShown('onboarding')"));
  assert.ok(handler.includes('fetchServingGroups()'));
  assert.ok(handler.includes('setTopicServingGroups'));
});

// ============================================================================
// Close path — handleTopicPickerDone (D10 + D-f ordering)
// ============================================================================

test('picker done: feed clears, suppression lifts BEFORE the save, telemetry fires', () => {
  const handler = slice('const handleTopicPickerDone', 'const handleVerticalNavigation');
  // D-f: the visible feed and in-memory seen refs clear so pre-filter cards
  // (including Today's Topic fetched behind the intro) are not excluded from
  // the post-filter refetch.
  assert.ok(handler.includes('setTopics([])'));
  assert.ok(handler.includes('topicsRef.current = []'));
  assert.ok(handler.includes('seenCardIdsRef.current.clear()'));
  assert.ok(handler.includes('seenTopicSlugsRef.current.clear()'));
  assert.ok(handler.includes('seenTopicKeysRef.current.clear()'));
  assert.ok(handler.includes('seenTitlesRef.current.clear()'));
  // D10: suppression lifts BEFORE saveTopicFilter — the prefs subscription's
  // force-refetch must not run inside the suppression window.
  const liftAt = handler.indexOf('setTopicOverlayOpen(false)');
  const saveAt = handler.indexOf('saveTopicFilter(filter)');
  assert.ok(liftAt >= 0, 'the suppression window closes');
  assert.ok(saveAt >= 0, 'the filter persists');
  assert.ok(liftAt < saveAt, 'setTopicOverlayOpen(false) precedes saveTopicFilter(filter)');
  // D-g telemetry: the payload is DERIVED from the built filter.
  assert.ok(handler.includes('recordTopicsSaved'));
  assert.ok(handler.includes('deriveTelemetryPayload(filter)'));
  assert.ok(handler.includes("source: 'onboarding'"));
  // The picker closes itself last.
  assert.ok(handler.includes('setTopicPickerOpen(false)'));
});

test('active topic change does not persist seen history while topic overlay is open', () => {
  const handler = slice('const handleActiveTopicChange', 'const handleOnboardingComplete');
  const guardAt = handler.indexOf('if (getFeedConfig().flags.topicOnboarding && isTopicOverlayOpen()) return;');
  const recordTitleAt = handler.indexOf('recordRecentTopicTitle(');
  const recordSeenAt = handler.indexOf('recordTopicSeen(');
  assert.ok(guardAt >= 0, 'overlay guard stops pre-picker seen writes');
  assert.ok(recordTitleAt > guardAt, 'guard precedes recordRecentTopicTitle');
  assert.ok(recordSeenAt > guardAt, 'guard precedes recordTopicSeen');
});

// ============================================================================
// Render — the picker is mounted with the frozen props contract
// ============================================================================

test('TopicPicker is mounted with the onboarding mode and the done handler', () => {
  assert.ok(APP_SRC.includes('<TopicPicker'));
  assert.ok(APP_SRC.includes('open={topicPickerOpen}'));
  assert.ok(APP_SRC.includes('mode="onboarding"'));
  assert.ok(APP_SRC.includes('onDone={handleTopicPickerDone}'));
  assert.ok(APP_SRC.includes('servingGroups={topicServingGroups}'));
  // The initial filter is a stable empty constant — onboarding never
  // pre-populates from prefs (the key is absent by definition).
  assert.ok(APP_SRC.includes('initialFilter={EMPTY_TOPIC_PICKER_FILTER}'));
  assert.ok(APP_SRC.includes('EMPTY_TOPIC_PICKER_FILTER'));
});

// ============================================================================
// Top-up gating — the two ways an unfiltered fetch could sneak in
// ============================================================================

test('handleLoadMoreTopics is suppressed while the overlay is open (D10)', () => {
  const handler = slice('const handleLoadMoreTopics = useCallback', 'const handleJumpToSavedTopic');
  assert.ok(
    handler.includes('getFeedConfig().flags.topicOnboarding && isTopicOverlayOpen()) return'),
    'the overlay-open guard short-circuits the whole top-up path'
  );
});

test('the discovery/random top-up is skipped while a topic filter is active', () => {
  const handler = slice('const handleLoadMoreTopics = useCallback', 'const handleJumpToSavedTopic');
  // The active-filter signal is derived from the landed prefs record.
  assert.ok(handler.includes('loadTopicFilter()'));
  assert.ok(handler.includes('topicFilterActive'));
  // BOTH client-side top-ups (no narrativeGroup metadata) are gated — an
  // ungated one would add unfiltered topics to a filtered feed.
  const gates = handler.match(/if \(!topicFilterActive && acceptedTotal < TARGET_BATCH_SIZE\)/g) ?? [];
  assert.equal(gates.length, 2, 'discovery AND random top-ups are both gated');
  assert.ok(handler.includes('fetchDiscoveryTopics'));
  assert.ok(handler.includes('fetchRandomHistoricalTopics'));
});

test('onboarding complete defers markIntroSeen and picker check until /api/flags settles', () => {
  const handler = slice('const handleOnboardingComplete', 'const handleTopicPickerDone');
  const deferGuardAt = handler.indexOf('if (!serverFlagsSettledRef.current)');
  const markIntroAt = handler.indexOf('markIntroSeen()');
  assert.ok(deferGuardAt >= 0, 'handleOnboardingComplete guards on serverFlagsSettledRef');
  assert.ok(
    handler.includes('deferredOnboardingCheckRef.current = true'),
    'early intro dismissal is deferred rather than dropped'
  );
  assert.ok(markIntroAt > deferGuardAt, 'markIntroSeen runs only after server flags settle');

  const flagsEffect = slice("fetch('/api/flags')", '// Hydrate global reported-media suppression');
  assert.ok(flagsEffect.includes('if (!active) return;'), 'stale StrictMode unmount cannot settle flags');
  assert.ok(flagsEffect.includes('serverFlagsSettledRef.current = true'));
  assert.ok(flagsEffect.includes('handleOnboardingCompleteRef.current()'));
});

