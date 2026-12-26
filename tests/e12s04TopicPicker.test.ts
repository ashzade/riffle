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
 *     from the story spec, the single centred column layout, the four card states, the
 *     check-circle-as-sole-select-target split, serving-catalog group hiding,
 *     and the fail-open taxonomy. Plus the ADR-0015 addendum phone parity:
 *     the phone footer (tally + full-width CTA), and the inline accordion at
 *     375px reached through the SSR test seam (initialRefiningGroup) — the
 *     expanded card, ALL-state chips, struck-but-tappable partial picks, and
 *     the triangle-only collapse control. The sheet's retirement and the
 *     recorded caption/collapse divergences are additionally pinned by source
 *     reads (same file, bottom section).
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
  getFooterScopeCounts,
  getGroupState,
  getGroupSubtopicCount,
  getRefineCaption,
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

test('getFooterScopeCounts (ADR-0015): ALL groups contribute their FULL subtopic count', () => {
  let s = createTopicPickerState(null, { groups: [] });
  assert.deepEqual(getFooterScopeCounts(s), { groupCount: 0, subtopicCount: 0 });
  // One ALL group: the full subtopic count — the md+ counter reads scope, not
  // explicit picks (unlike the frozen mobile getFooterCounts contract).
  s = toggleGroup(s, HM);
  assert.deepEqual(getFooterScopeCounts(s), { groupCount: 1, subtopicCount: HM_TOTAL });
  // Explicit picks replace the full count for that group.
  s = openRefine(s, HM);
  s = toggleRefinePick(s, HM, DISCOVERY_CATEGORIES[HM][0]);
  assert.deepEqual(getFooterScopeCounts(s), { groupCount: 1, subtopicCount: 1 });
  // A second ALL group adds its own full count.
  s = toggleGroup(s, SP);
  assert.deepEqual(getFooterScopeCounts(s), {
    groupCount: 2,
    subtopicCount: 1 + SP_TOTAL,
  });
  // The mobile contract stays frozen: ALL groups contribute 0 PICKS there.
  assert.equal(getFooterCounts(s).pickCount, 1, 'mobile PICKS suffix unchanged');
});

test('getRefineCaption (ADR-0015): ALL vs explicit picks, runtime-derived', () => {
  let s = openRefine(createTopicPickerState(null, { groups: [] }), HM);
  // ALL (no pick entry): getRefineCounts reports picked = total.
  assert.equal(getRefineCaption(s, HM), `ALL ${HM_TOTAL} SUBTOPICS`);
  s = toggleRefinePick(s, HM, DISCOVERY_CATEGORIES[HM][0]);
  s = toggleRefinePick(s, HM, DISCOVERY_CATEGORIES[HM][1]);
  assert.equal(getRefineCaption(s, HM), `2 OF ${HM_TOTAL} SUBTOPICS · FEED TUNED`);
  // Picking the full list normalises to ALL — the caption flips back.
  for (const cat of DISCOVERY_CATEGORIES[HM].slice(2)) {
    s = toggleRefinePick(s, HM, cat);
  }
  assert.equal(getRefineCaption(s, HM), `ALL ${HM_TOTAL} SUBTOPICS`);
});

test('accordion single-expansion (ADR-0015): refiningGroup stays singular; Esc collapses', () => {
  let s = createTopicPickerState(null, { groups: [] });
  s = openRefine(s, HM);
  assert.equal(getGroupState(s, HM), 'refining');
  // Opening a second group collapses the first — one expanded panel at a time.
  s = openRefine(s, SP);
  assert.equal(s.selection.refiningGroup, SP, 'refiningGroup stays singular');
  assert.equal(getGroupState(s, HM), 'selected-all', 'the first group collapsed');
  assert.equal(getGroupState(s, SP), 'refining');
  // Esc/close collapses the expanded panel without touching the selection.
  const closed = closeRefine(s);
  assert.equal(closed.selection.refiningGroup, null);
  assert.ok(closed.selection.selected.includes(HM));
  assert.ok(closed.selection.selected.includes(SP));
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

test('renders the onboarding overlay: exact copy, dialog semantics, single centred column, nine cards', () => {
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
  // Single centred column shared across header, topic list, and footer.
  assert.ok(html.includes('grid-cols-1'));
  assert.ok(!html.includes('md:grid-cols-2'), 'single column at md');
  assert.ok(!html.includes('lg:grid-cols-3'), 'single column at lg');
  assert.equal(
    (html.match(/max-w-3xl/g) ?? []).length,
    3,
    'header, topic list, and footer share the same centred column'
  );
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

// ADR-0015 breakpoint seam: stub window.matchMedia so useMediaQuery resolves
// a specific render path under SSR (house pattern, tests/feedDeckSurfaceRender.test.ts).
function renderWithViewport(
  width: number,
  matchesMd: boolean,
  props: Partial<TopicPickerProps> = {}
): string {
  const hadWindow = 'window' in globalThis;
  const priorWindow = (globalThis as { window?: unknown }).window;
  try {
    (globalThis as { window?: unknown }).window = {
      innerWidth: width,
      innerHeight: 900,
      matchMedia: (query: string) => ({
        matches: query === '(min-width: 768px)' ? matchesMd : false,
        addEventListener: () => {},
        removeEventListener: () => {},
      }),
    };
    return render(props);
  } finally {
    if (hadWindow) {
      (globalThis as { window?: unknown }).window = priorWindow;
    } else {
      delete (globalThis as { window?: unknown }).window;
    }
  }
}

test('md+ footer counter (ADR-0015): runtime scope, singular-aware, no PICKS suffix', () => {
  // Zero selection.
  const zero = renderWithViewport(1440, true);
  assert.match(zero, /0\D*TOPICS\D*0\D*SUBTOPICS/, 'N TOPICS · M SUBTOPICS');
  assert.ok(zero.includes('CONTINUE'), 'CTA present');
  assert.ok(!zero.includes('PICKS'), 'the mobile PICKS suffix is dropped at md+');
  // One ALL group: singular TOPIC + the FULL subtopic scope (ALL counts whole).
  const one = renderWithViewport(768, true, { initialFilter: { groups: [HM] } });
  assert.match(one, /1\D*TOPIC(?!S)/, 'singular TOPIC');
  assert.match(one, new RegExp(`${HM_TOTAL}\\D*SUBTOPICS`), 'ALL group counts whole');
});

test('phone footer (ADR-0015 addendum): scope tally above a full-width CTA — no PICKS suffix', () => {
  // A real phone (matchMedia present, md query false) keeps the phone branch.
  const html = renderWithViewport(375, false);
  // The tally carries the counts (runtime-derived, singular-aware):
  // "0 TOPICS · 0 SUBTOPICS". \D* absorbs React's <!-- --> text separators.
  assert.match(html, /0\D*TOPICS?\D*·\D*0\D*SUBTOPICS/, 'scope tally above the CTA');
  // DOM order: the tally sits ABOVE the CTA row (the mockup's stack).
  assert.ok(html.indexOf('SUBTOPICS') < html.indexOf('CONTINUE'), 'tally above the CTA');
  // The "· N PICKS" suffix is retired — the tally carries the counts.
  assert.ok(!html.includes('PICKS'), 'the "· N PICKS" suffix is retired');
  // CONTINUE fills the row — full-width CTA per the phone mockup.
  assert.ok(html.includes('CONTINUE'), 'CTA present');
  assert.ok(html.includes('flex-1 cursor-pointer rounded-xl'), 'full-width CTA');
  // No hairline divider on the phone footer (that is the md+ pattern).
  assert.ok(!html.includes('border-t border-[#10231A]/12'), 'no hairline divider at phone width');
});

// The refine surface is ONE inline accordion at every breakpoint (ADR-0015
// addendum): the phone sheet is retired, the dark canvas is gone, and the
// only breakpoint-driven pieces are the recorded divergences — caption text,
// collapse-control label, and footer layout. The accordion DOM is pinned at
// 375px through the SSR test seam (initialRefiningGroup) below; the retired
// machinery and the light chrome are pinned on the source (house pattern,
// tests/noDragSurface.test.ts).
test('inline accordion contract (source pin): one in-grid expansion path at EVERY breakpoint', () => {
  const src = readFileSync(new URL('../src/components/TopicPicker.tsx', import.meta.url), 'utf8');
  // The breakpoint seam still drives the RECORDED divergences (caption text,
  // collapse label, footer layout) — not the surface shape (addendum §5).
  assert.ok(src.includes('useMediaQuery'), 'media-query hook');
  assert.ok(src.includes('(min-width: 768px)'), 'md breakpoint query');
  // ONE render path: the refining branch is no longer gated on isMdUp.
  assert.ok(src.includes('if (isRefining) {'), 'single accordion path (no isMdUp gate)');
  assert.ok(!src.includes('isRefining && isMdUp'), 'no breakpoint-gated surface shape');
  // The expanded card spans the grid in place — document order preserved.
  assert.ok(src.includes('md:col-span-full'), 'full-grid-width expansion');
  // 2px riffle-green border + mint fill.
  assert.ok(src.includes('border-2 border-[#1F7A4D] bg-[#CFE8D5]'), 'green border + mint fill');
  // Collapse control: md+ word + glyph; phones triangle-only with the
  // accessible name carried by aria-label (addendum §5 divergence).
  assert.ok(src.includes("{isMdUp && 'Collapse'}"), 'md+ "Collapse" word');
  assert.ok(src.includes('▲'), 'collapse glyph');
  assert.ok(src.includes('aria-label={`Collapse ${label} subtopics`}'), 'accessible name on the control');
  // Body re-click and Esc route through closeRefine at every breakpoint.
  assert.ok(src.includes("e.key === 'Escape'"), 'Esc collapses the expanded panel');
  assert.ok(src.includes('closeRefine'), 'collapse routes through closeRefine');
  // Chip tray contract: ALL state (zero explicit picks — the default when a
  // topic first expands) renders EVERY chip included (white fill, green border,
  // aria-pressed=true): owner ruling 2026-12-19 — a strikethrough wall beside
  // "ALL N SUBTOPICS" read as everything excluded. Partial selections keep the
  // struck-through not-picked style; chips are never disabled, always real
  // aria-pressed toggles.
  const trayStart = src.indexOf('orderSubcategoriesByRank(group, orderSnapshot).map');
  assert.ok(trayStart !== -1, 'inline chip tray maps the group categories');
  const tray = src.slice(trayStart, src.indexOf('</article>', trayStart));
  assert.ok(src.includes('allState = currentPicks.length === 0'), 'ALL-state derivation (zero explicit picks)');
  assert.ok(tray.includes('const included = isPicked || allState'), 'ALL state renders every chip included');
  assert.ok(tray.includes('aria-pressed={included}'), 'chips stay aria-pressed toggles (true in ALL state)');
  assert.ok(tray.includes('line-through'), 'partial-selection not-picks keep strikethrough');
  assert.ok(!tray.includes('disabled'), 'chips are never disabled');
  // Caption + footer counter derive from the state helpers — nothing hardcoded.
  assert.ok(src.includes('getRefineCaption'), 'md+ caption helper');
  assert.ok(src.includes('getRefineCounts'), 'phone caption derives from the same counts');
  assert.ok(src.includes('getFooterScopeCounts'), 'scope counter helper (both footers)');
  // Recorded phone caption divergence (addendum §5): bare tally, no
  // "· FEED TUNED" suffix — runtime-derived from the same counts.
  assert.ok(src.includes('OF ${refineTotal} SUBTOPICS'), 'phone "N OF M SUBTOPICS"');
  assert.ok(src.includes('ALL ${refineTotal} SUBTOPICS'), 'phone "ALL M SUBTOPICS"');
});

test('phone sheet retired + light chrome everywhere (source pin): no portal sheet, no nested trap, paper ground', () => {
  const src = readFileSync(new URL('../src/components/TopicPicker.tsx', import.meta.url), 'utf8');
  // The overlay: ONE light paper ground at every breakpoint — the dark canvas
  // and its md: split are retired (addendum §1).
  assert.ok(src.includes('z-[85]'));
  assert.ok(src.includes('flex flex-col bg-[#F7F5EE]'), 'paper ground at every breakpoint');
  assert.ok(!src.includes('bg-[#10231A] md:bg-[#F7F5EE]'), 'no dark-canvas breakpoint split');
  // Light header chrome at every width: no light-on-dark classes remain.
  assert.ok(!src.includes('text-[#F7F5EE]/60'), 'no dark eyebrow');
  assert.ok(!src.includes('text-[#CFE8D5]'), 'no dark subtitle');
  assert.ok(!src.includes('md:text-[#10231A]'), 'no breakpoint-gated headline');
  assert.ok(!src.includes('bg-[#E8B84B]'), 'no amber dirty dot (ink at every width)');
  // The dialog itself still portals to body (the e12s05 stacking-context fix);
  // the refine surface does NOT.
  assert.ok(src.includes('createPortal(dialog, document.body)'), 'dialog portal intact');
  // The sheet's machinery is gone at every width: no renderer, no refs, no
  // preview strip, no explicit close, no bottom-sheet chrome, no z-[90] layer.
  assert.ok(!src.includes('renderSurface'), 'no sheet renderer');
  assert.ok(!src.includes('surfaceRef'), 'no sheet ref');
  assert.ok(!src.includes('chipAreaRef'), 'no chip-area ref');
  assert.ok(!src.includes('YOUR FEED SO FAR'), 'no preview strip');
  assert.ok(!src.includes('Close refine'), 'no sheet close button');
  assert.ok(!src.includes('rounded-t-[24px]'), 'no bottom sheet');
  assert.ok(!src.includes('z-[90]'), 'no sheet stacking layer');
  // No nested trap: the overlay's trap alone contains the accordion.
  assert.ok(src.includes('useFocusTrap(overlayRef'), 'overlay trap');
  assert.ok(!src.includes('useFocusTrap(surfaceRef'), 'no surface trap');
});

// ============================================================================
// 2b. Expanded-card DOM at phone width (ADR-0015 addendum)
// ============================================================================
// The SSR test seam (initialRefiningGroup) routes through openRefine, so the
// seeded group carries its normal ALL-first selection — exactly the state a
// card-body tap produces. This makes the accordion DOM reachable at 375px
// without a browser harness.

function expandedCardHtml(group: NarrativeGroup, html: string): string {
  const start = html.indexOf(`data-topic-card="${group}"`);
  assert.ok(start !== -1, `card for ${group} rendered`);
  return html.slice(start, html.indexOf('</article>', start));
}

test('expanded card at phone width (DOM): in-grid accordion, ALL-state chips, triangle-only collapse', () => {
  const html = renderWithViewport(375, false, { initialRefiningGroup: HM });
  // ONE expanded card among the nine — no portal sheet anywhere in the markup.
  assert.equal((html.match(/data-topic-card="/g) ?? []).length, NARRATIVE_GROUPS.length);
  assert.ok(!html.includes('YOUR FEED SO FAR'), 'no preview strip');
  assert.ok(!html.includes('Close refine'), 'no sheet close button');
  const card = expandedCardHtml(HM, html);
  // Green border + mint fill + grid-width expansion (single column at 375px).
  assert.ok(card.includes('border-2 border-[#1F7A4D] bg-[#CFE8D5]'), 'green border + mint fill');
  assert.ok(card.includes('md:col-span-full'), 'grid-width expansion');
  // ALL-state caption on the phone: bare tally, no "· FEED TUNED".
  assert.ok(card.includes(`ALL ${HM_TOTAL} SUBTOPICS`), 'phone ALL caption');
  assert.ok(!card.includes('FEED TUNED'), 'no md+ caption suffix at phone width');
  // ALL-state chip rule: EVERY chip included — aria-pressed=true, no strike.
  const pressed = [...card.matchAll(/aria-pressed="(true|false)"/g)].map((m) => m[1]);
  assert.ok(pressed.length >= HM_TOTAL + 1, 'check circle + one chip per subtopic');
  assert.ok(pressed.every((v) => v === 'true'), 'ALL state renders every chip included');
  assert.ok(!card.includes('line-through'), 'no struck chips in ALL state');
  // Triangle-only collapse control with the accessible name (no "Collapse"
  // word at phone width — addendum §5 divergence).
  assert.ok(card.includes('▲'), 'collapse glyph');
  assert.ok(
    card.includes(`aria-label="Collapse ${TOPIC_PICKER_SHORT_LABELS[HM]} subtopics"`),
    'accessible name carries the control'
  );
  assert.ok(!card.includes('>Collapse<'), 'no "Collapse" word at phone width');
});

test('partial picks at phone width (DOM): struck chips stay real toggles', () => {
  const picked = DISCOVERY_CATEGORIES[HM].slice(0, 2);
  const html = renderWithViewport(375, false, {
    initialFilter: { groups: [HM], categories: { [HM]: picked } },
    initialRefiningGroup: HM,
  });
  const card = expandedCardHtml(HM, html);
  // Phone caption reads the partial tally (no md+ suffix).
  assert.ok(card.includes(`2 OF ${HM_TOTAL} SUBTOPICS`), 'phone partial caption');
  assert.ok(!card.includes('FEED TUNED'), 'no md+ caption suffix at phone width');
  // Picked chips: pressed, unstruck. Unpicked: struck BUT still real
  // aria-pressed=false toggles — never disabled (owner ruling: the
  // strikethrough is the "not picked" expression, not a disabled state).
  const chipSegments = card.split('<button').slice(1).filter((b) => b.includes('line-through'));
  assert.equal(chipSegments.length, HM_TOTAL - 2, 'every unpicked chip is struck');
  for (const chip of chipSegments) {
    assert.ok(chip.includes('aria-pressed="false"'), 'struck chip stays an aria-pressed toggle');
    assert.ok(!chip.includes('disabled'), 'struck chip is never disabled');
    assert.ok(chip.includes('cursor-pointer'), 'struck chip stays tappable');
  }
  const pressedChips = card.split('<button').slice(1).filter((b) => b.includes('bg-white'));
  assert.ok(pressedChips.length >= 2, 'picked chips render the included style');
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
