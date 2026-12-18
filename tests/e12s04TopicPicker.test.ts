/**
 * story: e12s04 — topic picker state machine, rendered states, and the D-g
 * telemetry wire contract.
 *
 * Three layers, in the repo's no-DOM-harness tradition (endOfDeckHonesty /
 * headingOutline pattern):
 *
 *  1. PURE state machine (topicPickerState.ts): selection lifecycle, the
 *     D8 normalisations (zero picks and all-picked both build to
 *     `{ groups: [] }`), runtime counts (§2.6 — nothing hardcoded), and the
 *     staleness rules (unknown groups/categories dropped, full pick lists
 *     collapse to ALL).
 *  2. RENDERED markup (renderToStaticMarkup, e02s03 pattern): the exact copy
 *     from the story spec, the 3/2/1 grid classes, the four card states, the
 *     check-circle-as-sole-select-target split, serving-catalog group hiding,
 *     and the fail-open taxonomy. The refine surface portals to
 *     document.body and cannot render under SSR — its contract is pinned by
 *     source reads instead (same file, bottom section).
 *  3. TELEMETRY WIRE (D-g): the real emitters run against a localStorage +
 *     fetch shim (tests/e12s03TopicPrefs.test.ts house pattern) and the
 *     flushed batch is asserted field-for-field — TOPIC_PICKER_SHOWN and
 *     TOPICS_SAVED carry exactly the metadata the ADR froze.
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
  EMPTY_SELECTION,
  buildTopicFilter,
  closeRefine,
  createTopicPickerState,
  deriveTelemetryPayload,
  getFooterCounts,
  getGroupState,
  getGroupSubtopicCount,
  getRefineCounts,
  openRefine,
  resolveVisibleGroups,
  selectionFromFilter,
  toggleGroup,
  toggleRefinePick,
} from '../src/services/topicPickerState';
import { TopicPicker } from '../src/components/TopicPicker';
import type { TopicPickerProps } from '../src/components/TopicPicker';
import { telemetryQueue } from '../src/services/telemetryService';

const HM: NarrativeGroup = 'HISTORICAL_MYSTERY';
const SP: NarrativeGroup = 'SCIENTIFIC_PHENOMENON';
const HM_TOTAL = DISCOVERY_CATEGORIES[HM].length;
const SP_TOTAL = DISCOVERY_CATEGORIES[SP].length;

// ============================================================================
// 1. Pure state machine
// ============================================================================

test('selectionFromFilter: drops unknown groups/categories, normalises to catalog order', () => {
  const sel = selectionFromFilter({
    groups: [SP, HM, 'NOT_A_GROUP' as NarrativeGroup],
    categories: {
      // unknown category dropped; valid ones re-ordered into catalog order
      [HM]: [DISCOVERY_CATEGORIES[HM][2], 'Category:Not real', DISCOVERY_CATEGORIES[HM][0]],
    },
  });
  assert.deepEqual(sel.selected, [HM, SP], 'catalog order, unknown group dropped');
  assert.deepEqual(sel.picks[HM], [DISCOVERY_CATEGORIES[HM][0], DISCOVERY_CATEGORIES[HM][2]]);
  assert.equal(sel.picks[SP], undefined, 'group without picks means ALL');
  assert.equal(sel.refiningGroup, null);
});

test('selectionFromFilter: a full-category pick list collapses to ALL (staleness rule)', () => {
  const sel = selectionFromFilter({
    groups: [HM],
    categories: { [HM]: [...DISCOVERY_CATEGORIES[HM]] },
  });
  assert.equal(sel.picks[HM], undefined, 'full list = ALL, future categories inherited');
  assert.equal(getGroupState({ visibleGroups: [HM], selection: sel }, HM), 'selected-all');
});

test('resolveVisibleGroups: fail-open to the full taxonomy (decision D-b)', () => {
  assert.deepEqual(resolveVisibleGroups(null), NARRATIVE_GROUPS, 'fetch failed');
  assert.deepEqual(resolveVisibleGroups([]), NARRATIVE_GROUPS, 'empty catalog');
  assert.deepEqual(
    resolveVisibleGroups(['NOT_A_GROUP', 'ALSO_NOT']),
    NARRATIVE_GROUPS,
    'all-unknown catalog'
  );
  // A real subset is offered in catalog order regardless of input order.
  const expected = NARRATIVE_GROUPS.filter((g) => g === HM || g === SP);
  assert.deepEqual(resolveVisibleGroups([SP, HM]), expected);
});

test('toggleGroup: selects ALL, deselects and clears picks, reselects ALL again', () => {
  let s = createTopicPickerState(null, { groups: [] });
  s = toggleGroup(s, HM);
  assert.equal(getGroupState(s, HM), 'selected-all');
  s = openRefine(s, HM);
  s = toggleRefinePick(s, HM, DISCOVERY_CATEGORIES[HM][0]);
  s = closeRefine(s); // the surface closing reveals the refined state
  assert.equal(getGroupState(s, HM), 'selected-refined');
  // Deselect clears the picks AND closes the refine surface.
  s = toggleGroup(s, HM);
  assert.equal(getGroupState(s, HM), 'unselected');
  assert.equal(s.selection.picks[HM], undefined);
  assert.equal(s.selection.refiningGroup, null);
  // Reselect starts from ALL again (picks do not survive a deselect).
  s = toggleGroup(s, HM);
  assert.equal(getGroupState(s, HM), 'selected-all');
});

test('openRefine: an unselected group becomes selected-ALL with the surface open', () => {
  const s = openRefine(createTopicPickerState(null, { groups: [] }), SP);
  assert.ok(s.selection.selected.includes(SP));
  assert.equal(s.selection.refiningGroup, SP);
  assert.equal(getGroupState(s, SP), 'refining', 'refining wins over the selected sub-states');
  const closed = closeRefine(s);
  assert.equal(closed.selection.refiningGroup, null);
  assert.deepEqual(closed.selection.selected, s.selection.selected, 'selection preserved');
});

test('toggleRefinePick: add, remove, ALL-normalisation both ends, unknown category no-op', () => {
  let s = createTopicPickerState(null, { groups: [] });
  s = openRefine(s, HM);
  const cats = DISCOVERY_CATEGORIES[HM];
  s = toggleRefinePick(s, HM, cats[0]);
  assert.deepEqual(s.selection.picks[HM], [cats[0]], 'catalog order');
  s = toggleRefinePick(s, HM, cats[1]);
  assert.deepEqual(s.selection.picks[HM], [cats[0], cats[1]]);
  // Removing back to empty means ALL (entry deleted, not an empty list).
  s = toggleRefinePick(s, HM, cats[0]);
  s = toggleRefinePick(s, HM, cats[1]);
  assert.equal(s.selection.picks[HM], undefined);
  // Picking the FULL list also normalises to ALL.
  for (const cat of cats) s = toggleRefinePick(s, HM, cat);
  assert.equal(s.selection.picks[HM], undefined, 'full coverage is ALL');
  // Unknown categories never touch the state.
  const before = s;
  s = toggleRefinePick(s, HM, 'Category:Not real');
  assert.equal(s, before, 'no-op returns the same state object');
});

test('the four card states (§2.6) resolve correctly', () => {
  let s = createTopicPickerState(null, { groups: [] });
  assert.equal(getGroupState(s, HM), 'unselected');
  s = toggleGroup(s, HM);
  assert.equal(getGroupState(s, HM), 'selected-all');
  s = openRefine(s, HM);
  assert.equal(getGroupState(s, HM), 'refining');
  s = toggleRefinePick(s, HM, DISCOVERY_CATEGORIES[HM][0]);
  assert.equal(getGroupState(s, HM), 'refining', 'surface open keeps refining');
  s = closeRefine(s);
  assert.equal(getGroupState(s, HM), 'selected-refined');
});

test('runtime counts (§2.6): subtopics, refine header, footer — derived, never hardcoded', () => {
  assert.equal(getGroupSubtopicCount(HM), HM_TOTAL);
  assert.equal(getGroupSubtopicCount('NOT_A_GROUP'), 0);
  let s = createTopicPickerState(null, { groups: [] });
  // Zero picks reports ALL (picked = total).
  assert.deepEqual(getRefineCounts(s, HM), { picked: HM_TOTAL, total: HM_TOTAL });
  s = openRefine(s, HM);
  s = toggleRefinePick(s, HM, DISCOVERY_CATEGORIES[HM][0]);
  s = toggleRefinePick(s, HM, DISCOVERY_CATEGORIES[HM][1]);
  assert.deepEqual(getRefineCounts(s, HM), { picked: 2, total: HM_TOTAL });
  // Footer: ALL groups contribute 0 picks; refined groups contribute their list.
  s = toggleGroup(s, SP); // select-all, 0 picks
  const counts = getFooterCounts(s);
  assert.equal(counts.groupCount, 2);
  assert.equal(counts.pickCount, 2, 'only the refined group contributes');
  assert.deepEqual(getFooterCounts(createTopicPickerState(null, { groups: [] })), {
    groupCount: 0,
    pickCount: 0,
  });
});

test('buildTopicFilter: D8 — zero picks and all-picked both mint { groups: [] }', () => {
  // SKIP path: the empty selection.
  assert.deepEqual(
    buildTopicFilter({ visibleGroups: [...NARRATIVE_GROUPS], selection: EMPTY_SELECTION }),
    { groups: [] }
  );
  // Zero picks CONTINUE.
  assert.deepEqual(buildTopicFilter(createTopicPickerState(null, { groups: [] })), { groups: [] });
  // Every visible group selected = full coverage = the unfiltered feed.
  let all = createTopicPickerState(null, { groups: [] });
  for (const g of NARRATIVE_GROUPS) all = toggleGroup(all, g);
  assert.deepEqual(buildTopicFilter(all), { groups: [] }, 'all-picked normalises to no filter');
  // Partial selection: catalog order, categories only for refined groups.
  let s = createTopicPickerState(null, { groups: [] });
  s = toggleGroup(s, SP);
  s = toggleGroup(s, HM);
  s = openRefine(s, HM);
  s = toggleRefinePick(s, HM, DISCOVERY_CATEGORIES[HM][1]);
  s = toggleRefinePick(s, HM, DISCOVERY_CATEGORIES[HM][0]);
  s = closeRefine(s);
  const filter = buildTopicFilter(s);
  assert.deepEqual(filter.groups, [HM, SP], 'group order follows the catalog');
  assert.deepEqual(filter.categories?.[HM], [DISCOVERY_CATEGORIES[HM][0], DISCOVERY_CATEGORIES[HM][1]], 'category order follows DISCOVERY_CATEGORIES');
  assert.equal(filter.categories?.[SP], undefined, 'unrefined group carries no category list');
});

test('buildTopicFilter: groups hidden by the serving catalog never mint a dead-end filter', () => {
  // A persisted selection includes a group the catalog no longer serves.
  const s = createTopicPickerState([HM, SP], { groups: [HM, 'LOST_INGENUITY' as NarrativeGroup] });
  assert.ok(!s.selection.selected.includes('LOST_INGENUITY'), 'hidden group dropped on open');
  const filter = buildTopicFilter(s);
  assert.deepEqual(filter.groups, [HM], 'only visible groups persist');
  // Selecting every VISIBLE group still normalises to { groups: [] }.
  let all = createTopicPickerState([HM, SP], { groups: [] });
  all = toggleGroup(all, HM);
  all = toggleGroup(all, SP);
  assert.deepEqual(buildTopicFilter(all), { groups: [] });
});

test('deriveTelemetryPayload: reads the BUILT filter (D-g field contract)', () => {
  assert.deepEqual(
    deriveTelemetryPayload({
      groups: [HM, SP],
      categories: { [HM]: ['Category:A', 'Category:B'] },
    }),
    { groupCount: 2, refinedGroupCount: 1, subtopicPickCount: 2 }
  );
  // The all-selected / zero-selection normalisation saves { groups: [] } → 0/0/0.
  assert.deepEqual(deriveTelemetryPayload({ groups: [] }), {
    groupCount: 0,
    refinedGroupCount: 0,
    subtopicPickCount: 0,
  });
});

// ============================================================================
// 2. Rendered markup (SSR)
// ============================================================================

function render(props: Partial<TopicPickerProps> = {}): string {
  return renderToStaticMarkup(
    createElement(TopicPicker, {
      open: true,
      mode: 'onboarding',
      initialFilter: { groups: [] },
      servingGroups: null,
      onDone: () => {},
      ...props,
    })
  );
}

test('renders the onboarding overlay: exact copy, dialog semantics, 3/2/1 grid, nine cards', () => {
  const html = render();
  // Exact copy per the story text spec — never paraphrased.
  assert.ok(html.includes('What pulls you down the rabbit hole?'), 'headline');
  assert.ok(html.includes('Pick a few topics. Riffle learns the rest as you flip.'), 'sub');
  assert.ok(html.includes('STEP 2 OF 3'), 'progress chrome');
  assert.ok(html.includes('Skip'), 'SKIP in the header row');
  assert.ok(html.includes('aria-label="Skip topic selection"'));
  // Dialog semantics.
  assert.ok(html.includes('role="dialog"'));
  assert.ok(html.includes('aria-modal="true"'));
  assert.ok(html.includes('aria-label="Choose your topics"'));
  // Grid: 3 columns ≥1024 (lg), 2 columns 768–1023 (md), 1 column <768.
  assert.ok(html.includes('grid-cols-1'));
  assert.ok(html.includes('md:grid-cols-2'));
  assert.ok(html.includes('lg:grid-cols-3'));
  // Nine cards — fail-open serves the full taxonomy when the catalog is null.
  assert.equal((html.match(/data-topic-card="/g) ?? []).length, NARRATIVE_GROUPS.length);
  // Settled short labels only — never invented. (Markup escapes `&`.)
  for (const g of NARRATIVE_GROUPS) {
    const label = TOPIC_PICKER_SHORT_LABELS[g].replace(/&/g, '&amp;');
    assert.ok(html.includes(label), `label for ${g}`);
  }
  // Nothing selected on a fresh open.
  assert.ok(!html.includes('aria-pressed="true"'));
  // Footer CTA stays ENABLED with zero picks (D8: zero groups ≡ no filter).
  assert.ok(html.includes('CONTINUE'));
  assert.ok(html.includes('TOPICS'));
  assert.ok(!html.includes('disabled'), 'CONTINUE is never disabled');
});

test('serving catalog hides empty groups; selected groups render the selected-all state', () => {
  const html = render({
    initialFilter: { groups: [HM] },
    servingGroups: [SP, HM], // input order deliberately reversed
  });
  // Only the two servable groups are offered (D11).
  assert.equal((html.match(/data-topic-card="/g) ?? []).length, 2);
  // Catalog order decides render order regardless of input order.
  const first = NARRATIVE_GROUPS.indexOf(HM) < NARRATIVE_GROUPS.indexOf(SP) ? HM : SP;
  const second = first === HM ? SP : HM;
  assert.ok(html.indexOf(`data-topic-card="${first}"`) < html.indexOf(`data-topic-card="${second}"`));
  // The selected card: pressed check circle + "all N subtopics" count line.
  const hmCard = html.slice(
    html.indexOf(`data-topic-card="${HM}"`),
    html.indexOf('</article>', html.indexOf(`data-topic-card="${HM}"`))
  );
  assert.ok(hmCard.includes('aria-pressed="true"'), 'check circle reflects selection');
  assert.ok(hmCard.includes(`all ${HM_TOTAL} subtopics`), 'selected-all count line');
  assert.ok(hmCard.includes('border-[#1F7A4D]'), 'green border on selection');
  assert.ok(hmCard.includes('bg-[#18623D]'), 'filled green check circle');
  // The unselected card: "N subtopics" count line, no pressed state.
  const spCard = html.slice(
    html.indexOf(`data-topic-card="${SP}"`),
    html.indexOf('</article>', html.indexOf(`data-topic-card="${SP}"`))
  );
  assert.ok(spCard.includes(`${SP_TOTAL} subtopics`), 'unselected count line');
  assert.ok(spCard.includes('aria-pressed="false"'));
});

test('check circle is the sole select target; the card body opens refine instead', () => {
  const html = render();
  // Every card carries exactly two buttons: the check circle (aria-pressed,
  // Select/Deselect label) and the body (opens refine). The whole card is
  // never a select target.
  const circles = html.match(/aria-pressed="false"/g) ?? [];
  assert.equal(circles.length, NARRATIVE_GROUPS.length, 'one check circle per card');
  assert.equal((html.match(/opens subtopic refine/g) ?? []).length, NARRATIVE_GROUPS.length);
  // ≥48px hit area on the check circle (h-12 w-12 = 48px).
  assert.ok(html.includes('h-12 w-12'), '48px check-circle hit area');
});

test('closed overlay renders nothing', () => {
  assert.equal(render({ open: false }), '');
});

// The refine surface portals to document.body — unreachable under SSR, so its
// contract is pinned on the source (house pattern, tests/noDragSurface.test.ts).
test('refine surface contract (source pin): portal, chips, Esc, breakpoints', () => {
  const src = readFileSync(new URL('../src/components/TopicPicker.tsx', import.meta.url), 'utf8');
  // Portaled OUTSIDE the overlay subtree so the nested trap cannot swallow it.
  assert.ok(src.includes('createPortal'));
  assert.ok(src.includes('document.body'));
  // Exact header + preview strip copy.
  assert.ok(src.includes('REFINE · '), 'header "REFINE · N OF M PICKED"');
  assert.ok(src.includes('PICKED'));
  assert.ok(src.includes('YOUR FEED SO FAR'), 'preview strip label');
  // One toggleable chip per subcategory with aria-pressed.
  assert.ok(src.includes('aria-pressed={isPicked}'));
  // Esc closes the sheet/panel only — never the picker itself.
  assert.ok(src.includes("e.key === 'Escape'"));
  // Explicit close path for touch devices (Esc is keyboard-only).
  assert.ok(src.includes('aria-label="Close refine"'));
  // Breakpoint surfaces: mobile bottom sheet (base), tablet chip row (md),
  // desktop right-side panel (lg).
  assert.ok(src.includes('rounded-t-[24px]'), 'mobile bottom sheet');
  assert.ok(src.includes('lg:right-0 lg:w-[26rem]'), 'desktop right-side panel');
  // The surface sits above the overlay (z-[85]) and the chrome (z-[70]).
  assert.ok(src.includes('z-[90]'));
  // The overlay itself: dark canvas, above chrome and Saved drawer.
  assert.ok(src.includes('z-[85]'));
  assert.ok(src.includes('bg-[#10231A]'));
});

// ============================================================================
// 3. Telemetry wire (D-g) — real emitters against the fetch shim
// ============================================================================

test('TOPIC_PICKER_SHOWN + TOPICS_SAVED emit the frozen D-g payload', async () => {
  telemetryQueue.recordTopicPickerShown('onboarding');
  telemetryQueue.recordTopicsSaved({
    groupCount: 2,
    refinedGroupCount: 1,
    subtopicPickCount: 3,
    source: 'onboarding',
  });
  await telemetryQueue.flush();
  const batch = fetchLog.find((c) => c.url === '/api/telemetry/batch');
  assert.ok(batch, 'flush posts the queued batch to /api/telemetry/batch');
  const events: any[] = batch.body.events;
  const shown = events.find((e) => e.eventType === 'TOPIC_PICKER_SHOWN');
  assert.ok(shown, 'TOPIC_PICKER_SHOWN is on the wire');
  assert.deepEqual(shown.metadata, { source: 'onboarding' });
  const saved = events.find((e) => e.eventType === 'TOPICS_SAVED');
  assert.ok(saved, 'TOPICS_SAVED is on the wire');
  assert.deepEqual(saved.metadata, {
    groupCount: 2,
    refinedGroupCount: 1,
    subtopicPickCount: 3,
    source: 'onboarding',
  });
  // The queue stamps identity + time; the picker never forges them.
  assert.ok(typeof shown.deviceId === 'string' && shown.deviceId.length > 0);
  assert.ok(typeof shown.timestamp === 'string' && shown.timestamp.length > 0);
});

test('the source union carries the e12s05 sources (D-g)', () => {
  const src = readFileSync(new URL('../src/services/telemetryService.ts', import.meta.url), 'utf8');
  assert.ok(
    src.includes("'onboarding' | 'editor' | 'chrome'"),
    "TopicTelemetrySource = 'onboarding' | 'editor' | 'chrome'"
  );
});
