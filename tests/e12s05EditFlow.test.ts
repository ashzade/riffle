/**
 * story: e12s05 — the topic EDIT flow (APPLY/CANCEL), the end-of-picks
 * exhaustion surface (chip eligibility), deselect-all ≡ show-everything, and
 * the e12s05 telemetry wire.
 *
 * Same three layers as e12s04TopicPicker.test.ts (no DOM harness — the repo's
 * endOfDeckHonesty / headingOutline tradition):
 *
 *  1. PURE state (topicPickerState): deselecting every group in the editor
 *     builds `{ groups: [] }` — byte-identical to what "Show everything"
 *     writes (D8), so the two broadening exits converge on one unfiltered
 *     feed — and `selectionsEqual` (the editor dirty-check) is order-insensitive
 *     on groups AND picks, so a re-order never reads as a user change.
 *  2. RENDERED markup (renderToStaticMarkup, e12s04 pattern): EndOfPicksSlide
 *     quick-add chips are DATA-DRIVEN — a 0-serving-card group never gets a
 *     chip and an already-selected group is never re-offered — plus the edit-mode
 *     picker chrome (EDIT eyebrow, "Your topics", Cancel, "APPLY · N TOPIC(S)",
 *     the "Edit your topics" dialog label, and NO Skip), pre-populated from the
 *     persisted filter.
 *  3. TELEMETRY WIRE: the real emitters run against the localStorage + fetch
 *     shim and the flushed batch is asserted field-for-field — FEED_EXHAUSTED_SHOWN
 *     carries `groupsWithCards`, and the editor-open moment emits TOPIC_PICKER_SHOWN
 *     source 'editor' (the e12s04 source union pre-wired for e12s05; ADR-0013's
 *     "FEED_PREFS_OPENED" is carried by that source, not a separate event name).
 *
 * The APPLY/CANCEL click wiring lives in App.tsx callbacks SSR never invokes —
 * pinned by source read (house pattern, e12s04 bottom section).
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

// ============================================================================
// localStorage + fetch shim (installed before any import that touches the DOM;
// node has no DOM — house pattern, tests/e12s03TopicPrefs.test.ts).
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

(globalThis as any).localStorage = new MemoryStorage();

const realFetch = globalThis.fetch;
const fetchLog: Array<{ url: string; body: any }> = [];
(globalThis as any).fetch = async (url: any, init?: any) => {
  fetchLog.push({
    url: String(url),
    body: init?.body ? JSON.parse(String(init.body)) : null,
  });
  return { ok: true, status: 200, json: async () => ({}) };
};

after(() => {
  if (realFetch) (globalThis as any).fetch = realFetch;
});

// ============================================================================
// Imports under test
// ============================================================================

import {
  NARRATIVE_GROUPS,
  DISCOVERY_CATEGORIES,
  TOPIC_PICKER_SHORT_LABELS,
} from '../src/data/curationConfig';
import type { NarrativeGroup } from '../src/data/curationConfig';
import {
  buildTopicFilter,
  createTopicPickerState,
  toggleGroup,
  selectionsEqual,
} from '../src/services/topicPickerState';
import type { TopicPickerSelection } from '../src/services/topicPickerState';
import { EndOfPicksSlide } from '../src/components/EndOfPicksSlide';
import { TopicPicker } from '../src/components/TopicPicker';
import type { TopicPickerProps } from '../src/components/TopicPicker';
import { telemetryQueue } from '../src/services/telemetryService';

const HM: NarrativeGroup = 'HISTORICAL_MYSTERY';
const SP: NarrativeGroup = 'SCIENTIFIC_PHENOMENON';
// The two groups the story names as having ZERO serving cards — they are real
// catalog groups with settled short labels, but the server never lists them in
// `groupsWithCards`, so they must never receive a quick-add chip.
const ZERO_CARD_GROUPS: NarrativeGroup[] = ['LOST_INGENUITY', 'CELESTIAL_ODDITIES'];
const GROUPS_WITH_CARDS = NARRATIVE_GROUPS.filter(
  (g) => !ZERO_CARD_GROUPS.includes(g)
);

// Markup escapes `&` (e12s04 pattern); short labels are the rendered chip text.
const chipLabel = (g: NarrativeGroup): string =>
  TOPIC_PICKER_SHORT_LABELS[g].replace(/&/g, '&amp;');

// ============================================================================
// 1. Pure state — deselect-all + the editor dirty-check
// ============================================================================

test('deselect-all in the editor builds { groups: [] } — the filter "Show everything" writes', () => {
  // The editor opens pre-populated with the reader's persisted selection (D5).
  let s = createTopicPickerState(null, { groups: [HM, SP] });
  assert.deepEqual(s.selection.selected, [HM, SP], 'pre-populated from the persisted filter');
  // Deselect every selected group — the deselect-all path.
  s = toggleGroup(s, HM);
  s = toggleGroup(s, SP);
  assert.deepEqual(s.selection.selected, [], 'nothing selected');
  // Zero selected groups build to { groups: [] } (D8) — byte-identical to what
  // App's handleShowEverything saves, so the editor's deselect-all and the
  // end-of-picks "Show everything" converge on the same unfiltered feed.
  assert.deepEqual(buildTopicFilter(s), { groups: [] });
});

test('selectionsEqual (the editor dirty-check): order-insensitive on groups AND picks', () => {
  const cat0 = DISCOVERY_CATEGORIES[HM][0];
  const cat1 = DISCOVERY_CATEGORIES[HM][1];
  const base: TopicPickerSelection = {
    selected: [HM, SP],
    picks: { [HM]: [cat0, cat1] },
    refiningGroup: null,
  };
  // Same groups + same picks in a different order → EQUAL. A re-order alone is
  // not a user change, so the editor never reads as dirty on open (the baseline
  // case: a serving-catalog prune or catalog-order normalisation is not an edit).
  const reordered: TopicPickerSelection = {
    selected: [SP, HM],
    picks: { [HM]: [cat1, cat0] },
    refiningGroup: null,
  };
  assert.ok(selectionsEqual(base, reordered), 'group/pick order does not matter');
  // A different group set diverges.
  const subset: TopicPickerSelection = {
    selected: [HM],
    picks: { [HM]: [cat0] },
    refiningGroup: null,
  };
  assert.ok(!selectionsEqual(base, subset), 'a different selection diverges');
  // Same groups but the refined picks changed → diverges.
  const unrefined: TopicPickerSelection = {
    selected: [HM, SP],
    picks: {},
    refiningGroup: null,
  };
  assert.ok(!selectionsEqual(base, unrefined), 'a refine change diverges');
  // Identical selections are equal.
  assert.ok(selectionsEqual(base, { ...base, selected: [...base.selected] }));
});

// ============================================================================
// 2. Rendered markup (SSR)
// ============================================================================

function renderEndOfPicks(props: {
  groupsWithCards: NarrativeGroup[];
  selectedGroups?: readonly NarrativeGroup[];
}): string {
  return renderToStaticMarkup(
    createElement(EndOfPicksSlide, {
      groupsWithCards: props.groupsWithCards,
      selectedGroups: props.selectedGroups ?? [],
      onAddTopic: () => {},
      onEditTopics: () => {},
      onShowEverything: () => {},
    })
  );
}

function renderPicker(props: Partial<TopicPickerProps> = {}): string {
  return renderToStaticMarkup(
    createElement(TopicPicker, {
      open: true,
      mode: 'edit',
      initialFilter: { groups: [HM, SP] },
      servingGroups: null,
      onDone: () => {},
      onCancel: () => {},
      ...props,
    })
  );
}

test('end-of-picks chip eligibility: a 0-serving-card group never gets a chip', () => {
  const html = renderEndOfPicks({ groupsWithCards: GROUPS_WITH_CARDS });
  // Exact exhaustion copy (never paraphrased).
  assert.ok(html.includes('the end of your picks.'), 'heading copy');
  assert.ok(html.includes('No more cards in your categories'), 'sub copy');
  assert.ok(html.includes('Add a topic'), 'quick-add section label');
  // A serving group that is NOT selected gets a quick-add chip (data-driven).
  assert.ok(html.includes(chipLabel(HM)), 'HM chip renders');
  assert.ok(html.includes(chipLabel(SP)), 'SP chip renders');
  // The two 0-serving-card groups never get a chip — their labels are absent
  // even though they are real catalog groups with settled short labels.
  for (const g of ZERO_CARD_GROUPS) {
    assert.ok(!html.includes(chipLabel(g)), `0-card ${g} gets no chip`);
  }
});

test('end-of-picks chip eligibility: an already-selected group is never re-offered', () => {
  // HM is selected → no chip for it (adding would be a no-op); SP unselected → chip.
  const html = renderEndOfPicks({
    groupsWithCards: GROUPS_WITH_CARDS,
    selectedGroups: [HM],
  });
  assert.ok(!html.includes(chipLabel(HM)), 'selected HM is not re-offered');
  assert.ok(html.includes(chipLabel(SP)), 'unselected SP is still offered');
});

test('end-of-picks: with every serving group selected, no chips remain — only the broaden exits', () => {
  const html = renderEndOfPicks({
    groupsWithCards: GROUPS_WITH_CARDS,
    selectedGroups: [...GROUPS_WITH_CARDS],
  });
  // addableGroups is empty → the "Add a topic" section is not rendered.
  assert.ok(!html.includes('Add a topic'), 'no quick-add section when all are selected');
  for (const g of GROUPS_WITH_CARDS) {
    assert.ok(!html.includes(chipLabel(g)), `no chip for selected ${g}`);
  }
  // The broaden exits still render (0 chips is a valid, non-dead-end state).
  assert.ok(html.includes('Edit topics'), 'Edit topics exit');
  assert.ok(html.includes('Show everything'), 'Show everything exit');
});

test('edit mode: EDIT eyebrow, "Your topics", Cancel, scope tally + APPLY, dialog label, and NO Skip', () => {
  const html = renderPicker();
  assert.ok(html.includes('EDIT'), 'EDIT eyebrow');
  assert.ok(html.includes('Your topics'), 'heading');
  assert.ok(html.includes('Your feed only shows these topics.'), 'sub');
  assert.ok(html.includes('Cancel'), 'Cancel button (edit-only)');
  // Dialog semantics switch to the editor label; Skip is onboarding-only.
  assert.ok(html.includes('role="dialog"'));
  assert.ok(html.includes('aria-label="Edit your topics"'));
  assert.ok(!html.includes('Skip topic selection'), 'no Skip in edit mode');
  // The footer tally carries the live selection count (ADR-0015 addendum —
  // the embedded "· N TOPICS" CTA suffix is retired): 2 groups pre-populated
  // → "2 TOPICS · M SUBTOPICS" with M derived from the taxonomy (HM + SP).
  // (\D keeps the match dot- and comment-proof; nothing is hardcoded.)
  const expectedSubtopics = DISCOVERY_CATEGORIES[HM].length + DISCOVERY_CATEGORIES[SP].length;
  const tally = html.match(
    new RegExp(`2\\D*TOPICS\\D*·\\D*${expectedSubtopics}\\D*SUBTOPICS`)
  );
  assert.ok(tally, `scope tally: 2 TOPICS · ${expectedSubtopics} SUBTOPICS`);
  // The tally sits ABOVE the CTA row (the mockup's stack), and the APPLY
  // button itself carries no embedded count.
  assert.ok(tally.index !== undefined && tally.index < html.indexOf('APPLY'), 'tally above the CTA');
  assert.ok(!/APPLY\D*\d\D*TOPICS/.test(html), 'APPLY carries no embedded count');
});

test('edit mode: the scope tally reads singular for one group, plural for two', () => {
  // The tally (not the CTA) carries the counts — ADR-0015 addendum. The
  // subtopic side is derived from the taxonomy, never hardcoded.
  const hmSubs = DISCOVERY_CATEGORIES[HM].length;
  const one = renderPicker({ initialFilter: { groups: [HM] } });
  assert.match(
    one,
    new RegExp(`1\\D*TOPIC(?!S)\\D*·\\D*${hmSubs}\\D*SUBTOPICS`),
    `one group → "1 TOPIC · ${hmSubs} SUBTOPICS"`
  );
  const spSubs = DISCOVERY_CATEGORIES[SP].length;
  const two = renderPicker({ initialFilter: { groups: [HM, SP] } });
  assert.match(
    two,
    new RegExp(`2\\D*TOPICS\\D*·\\D*${hmSubs + spSubs}\\D*SUBTOPICS`),
    `two groups → "2 TOPICS · ${hmSubs + spSubs} SUBTOPICS"`
  );
});

test('edit mode: pre-populates the current prefs (exactly the persisted groups are selected)', () => {
  const html = renderPicker();
  // The persisted groups render; with servingGroups null the full taxonomy is
  // offered, so exactly the two persisted groups carry a pressed check circle.
  assert.equal(
    (html.match(/aria-pressed="true"/g) ?? []).length,
    2,
    'exactly HM + SP are selected on open'
  );
  assert.ok(html.includes(chipLabel(HM)), 'HM card renders');
  assert.ok(html.includes(chipLabel(SP)), 'SP card renders');
});

// ============================================================================
// 3. Telemetry wire — real emitters against the fetch shim
// ============================================================================

test('FEED_EXHAUSTED_SHOWN carries groupsWithCards; the editor emits TOPIC_PICKER_SHOWN source editor', async () => {
  telemetryQueue.recordFeedExhaustedShown({ groupsWithCards: 3 });
  telemetryQueue.recordTopicPickerShown('editor');
  await telemetryQueue.flush();
  const batch = fetchLog.find((c) => c.url === '/api/telemetry/batch');
  assert.ok(batch, 'flush posts the queued batch to /api/telemetry/batch');
  const events: any[] = batch.body.events;
  const exhausted = events.find((e) => e.eventType === 'FEED_EXHAUSTED_SHOWN');
  assert.ok(exhausted, 'FEED_EXHAUSTED_SHOWN is on the wire');
  assert.deepEqual(exhausted.metadata, { groupsWithCards: 3 });
  // The editor-open moment is the ADR's "FEED_PREFS_OPENED" — carried by
  // TOPIC_PICKER_SHOWN source 'editor' (the e12s04 source union), not a new event.
  const shown = events.find(
    (e) => e.eventType === 'TOPIC_PICKER_SHOWN' && e.metadata?.source === 'editor'
  );
  assert.ok(shown, 'TOPIC_PICKER_SHOWN source editor is on the wire');
  assert.deepEqual(shown.metadata, { source: 'editor' });
});

// ============================================================================
// 4. Source pins — the click wiring SSR never invokes
// ============================================================================

test('APPLY/CANCEL wiring (source pin): Done saves + refetches, Cancel does not persist', () => {
  const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
  // The editor opens: D10 suppression brackets it + the editor-open telemetry.
  assert.ok(
    app.includes("recordTopicPickerShown('editor')"),
    'editor-open emits TOPIC_PICKER_SHOWN source editor'
  );
  // APPLY (onDone) persists the built filter; the onTopicFilterChange
  // subscription refetches the filtered feed (no manual refetch needed).
  assert.ok(/handleTopicEditorDone[\s\S]*?saveTopicFilter\(filter\)/.test(app), 'APPLY saves');
  // CANCEL (onCancel) only dismisses the editor — it must NOT save. Slice the
  // handler body (Cancel → the next handler) and assert no persist inside it.
  const cancelBody = app.slice(
    app.indexOf('const handleTopicEditorCancel'),
    app.indexOf('const handleAddTopic')
  );
  assert.ok(cancelBody.includes('setTopicOverlayOpen(false)'), 'CANCEL dismisses');
  assert.ok(!cancelBody.includes('saveTopicFilter'), 'CANCEL must not persist');
  // "Show everything" clears the filter to { groups: [] }.
  assert.ok(
    /handleShowEverything[\s\S]*?saveTopicFilter\(\{ groups: \[\] \}\)/.test(app),
    'Show everything clears the filter'
  );
});

test('EndOfPicksSlide is wired to the exhaustion fact and emits FEED_EXHAUSTED_SHOWN (source pin)', () => {
  const eop = readFileSync(
    new URL('../src/components/EndOfPicksSlide.tsx', import.meta.url),
    'utf8'
  );
  assert.ok(eop.includes('recordFeedExhaustedShown'), 'the slide emits FEED_EXHAUSTED_SHOWN on mount');
  assert.ok(
    eop.includes('!selectedGroups.includes(group)'),
    'chip eligibility is data-driven (excludes selected groups)'
  );
  // FeedContainer renders EndOfPicksSlide for the exhaustion fact (not the bare
  // LoadingSlide terminal), gated on the server's `exhaustion` fact.
  const fc = readFileSync(
    new URL('../src/components/FeedContainer.tsx', import.meta.url),
    'utf8'
  );
  assert.ok(fc.includes('<EndOfPicksSlide'), 'FeedContainer renders the exhaustion slide');
  assert.ok(fc.includes('feedExhaustion ?'), 'the slide is conditional on the exhaustion fact');
  // App only sets the exhaustion fact when the flag is ON — zero change when off.
  const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
  assert.ok(
    app.includes('flags.topicOnboarding && exhaustion'),
    'exhaustion fact is flag-gated (zero behavior change when off)'
  );
});

test('the editor dirty-check uses selectionsEqual + the UNSAVED CHANGES indicator (source pin)', () => {
  const tp = readFileSync(
    new URL('../src/components/TopicPicker.tsx', import.meta.url),
    'utf8'
  );
  assert.ok(tp.includes('selectionsEqual'), 'dirty = selection diverged from the persisted baseline');
  assert.ok(tp.includes('Unsaved changes'), 'dirty indicator copy');
  assert.ok(tp.includes('role="status"'), 'dirty indicator is a live region');
});