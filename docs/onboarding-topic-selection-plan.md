# Plan — Onboarding Topic Selection & Feed Filtering

**Status:** Revision 2 — **APPROVED** (owner, 2026-12-16: "go with recommendations") · ready for pi handoff · **Date:** 2026-12-16 · **Author:** riffle-ops (Hermes)
**Mockups:** `assets/onboarding/` — `onboarding-desktop.png`, `onboarding-tablet.png`, `onboarding-mobile.png`, `card-states.png`, `mobile-edit-topics.png`, `mobile-end-of-picks.png`, `mobile-saved-drawer.png`
**Related:** `src/data/curationConfig.ts` (taxonomy), `docs/hermes/2026-12-15/03-taxonomy-hierarchy.md`, ADR-0006/0009/0010/0012, `PRODUCT.md`, serving-set measurement `docs/hermes/2026-12-16/01-serving-set-measurement.md`

**Revision 2 changes:** owner decisions D1–D4 recorded; six design concerns folded in (§5.6 select/refine split, §5.2 stale-list rules, §4 measurement, §5.8 fetch/impression suppression + trigger definition, §5.5 request versioning, §5.9 discoverability); normalization split into its own story (§8); empty-group handling added (D11); "58 categories" corrected to 59 (ADR-0012).

---

## 1. What we're building

Owner requirements:

1. **First-run topic selection** — onboarding step where a new user picks topics (narrative groups) and, optionally, narrows each to specific sub-topics (discovery categories).
2. **Filtered feed** — every card the feed serves afterwards matches the user's selection.
3. **Change it later** — an editable surface so the selection is never permanent.

**D1 is answered:** the seven attached mockups define the flow and screens (§2). The picker is a full-screen takeover, not a small modal.

## 2. What the mockups specify

### 2.1 The picker screen (`onboarding-*.png`, "STEP 2 OF 3")

- Headline: "What pulls you down the rabbit hole?" · sub: "Pick a few topics. Riffle learns the rest as you flip."
- 3×3 grid of topic cards: display title, sub-topic count badge, checkmark state.
- Selected topics feed a refine surface — desktop: right-hand panel, tablet: chip row, mobile: bottom sheet — header "REFINE · N OF M PICKED", toggleable chips per sub-topic, preview strip ("YOUR FEED SO FAR").
- Footer CTA: "CONTINUE · N TOPICS →" (desktop/tablet) / "CONTINUE · N TOPICS · M PICKS" (mobile). Tablet: SKIP top-right.
- Responsive: desktop panel / tablet chips / mobile sheet; 2×2 tablet fallback; desktop degrades to the mobile sheet.

### 2.2 Topic-card states (`card-states.png`) — resolves the select/refine ambiguity

Four states per card: **UNSELECTED** (empty circle, "N SUBTOPICS") → **SELECTED ALL** (green border + check, "ALL N SUBTOPICS", REFINE) → **SELECTED REFINED** (green "N OF M PICKED", REFINE) → **REFINING** (green tint, solid REFINING button; right panel or bottom sheet opens).

Target split (owner concern #1, adopted):

- **Check circle = the only select target.** It toggles select ↔ deselect (both directions), as its own ≥48px hit target.
- **Card body / REFINE button = opens the refine surface.** Never toggles selection.
- Count line turns green when a group is refined; on mobile REFINE collapses to the tappable count line.
- The four mocked states already encode this — no additional mockup states are required.

### 2.3 Editor screen (`mobile-edit-topics.png`) — "Your topics"

Same card grid, reached later (from the Saved drawer or chrome icon). Header note: "Changes apply from your next cards." Top bar: CANCEL + "UNSAVED CHANGES" indicator. Footer: "APPLY · N TOPICS". Per-card REFINE as in the picker.

### 2.4 End-of-picks screen (`mobile-end-of-picks.png`)

Strict exhaustion end state (this answers D2): "That's the end of your picks" — copy confirms the user flipped through every card in their topics. Surfaces: **ADD A TOPIC** quick-add chips (unselected groups), **EDIT TOPICS**, primary "BROADEN YOUR TOPICS →", underlined "SHOW EVERYTHING".

### 2.5 Saved drawer (`mobile-saved-drawer.png`)

"YOUR TOPICS" section: one row per selected group with its sub-topic picks (or "All N subtopics"), an EDIT TOPICS button, and the note "Your feed only shows these topics." Below: "SAVED CARDS · N" (existing saved cards). Closes via ×.

### 2.6 Count rules (spec, not mockup literals)

Every count derives from `src/data/curationConfig.ts` at runtime — never hardcoded. Mockup-internal inconsistencies ("3 OF 8 PICKED" vs "12 SUBTOPICS") are settled by these rules:

| Surface | Rule |
|---|---|
| Card badge | `DISCOVERY_CATEGORIES[group].length` |
| Refine header | `pickedInGroup.length` of `DISCOVERY_CATEGORIES[group].length` |
| Footer | selected groups count + total sub-topic picks |
| "M PICKS" | sum of refined picks across groups (groups selected "ALL" contribute 0 picks) |

## 3. Current state

- **Taxonomy** (`src/data/curationConfig.ts`): 9 narrative groups → **59** discovery categories (58 + `Category:Alternate reality games`, ADR-0012). Display labels differ from card titles in the feed — the picker needs its own short-label map (§5.3).
- **Cards already carry the metadata:** pool and archive cards get `metadata.narrativeGroup` + `metadata.parentCategory` at harvest; the serving index (`server/servingIndex.ts`) gates on active status, ≥5-card deck, safety verdicts.
- **Measured serving set (2026-12-16):** **946 cards** (388 hot pool + 558 archive stubs; 1,022 active archive rows, 76 rejected for thin decks). **2 of 9 groups have zero cards** (`LOST_INGENUITY`, `CELESTIAL_ODDITIES` — added yesterday via ADR-0010, harvest hasn't filled them). **76% of serving cards carry a non-canonical parent category.** Details: `docs/hermes/2026-12-16/01-serving-set-measurement.md`.
- **Feed API:** `POST /api/feed` (`server.ts`) → `server/feedEngine.ts` (`buildBatch` → `pickCards` → `decideCardBatch`), served from the in-memory `servingIndex`. The filter belongs **server-side** so every consumer (client, share previews, future surfaces) gets filtered feeds, not just the web app.
- **Device identity exists:** `deviceId` + telemetry queue + `server/userSignals.ts` (`getCategoryAffinity`). **No user-preference persistence exists** — nothing stores topic picks today.
- **Onboarding today:** first-visit intro card (Row 0, `IntroCard.tsx`, never-nag per ADR-0006) + intro telemetry. No topic selection exists.
- **Feature flags:** `src/config/feedConfig.ts` uses `FF_*` gates; the new flow ships behind one.

## 4. Measurement findings that shape the design

From `docs/hermes/2026-12-16/01-serving-set-measurement.md` (real serving path: pool + archive through the actual servability gate):

1. **Thin pools are real.** Median **5 cards** per canonical (group, sub-topic) pair; **15 pairs have <5**; worst pairs have 1–3 (Cryptids, Legendary creatures, Fraudsters, Escapees, Ghost towns…). A first-time user who narrows to one small sub-topic can hit the end-of-picks screen within minutes. → D2's end-of-picks CTA screen is the right behavior; strict filtering stands.
2. **29 of 59 sub-topics have zero cards today**; 2 entire groups (Lost Ingenuity, Cosmic Oddities) have zero. Selecting them is a dead end. → Picker must be data-aware: hide (or mark) empty groups; quick-add chips only offer groups with ≥1 serving card (**D11**). The end-of-picks mockup's "+ Lost Ingenuity" chip is a trap today.
3. **76% of serving cards (718/946) carry non-canonical parents** — prefix-stripped names (`Historical mysteries` ×66), source markers (`Wikipedia DYK` ×179), bare group names, article titles, non-taxonomy Wikipedia categories (`Category:Pseudoscience` ×196), cross-group categories (`Category:Impostors` ×27 on Biographical rows). Under refined picks, strict canonical matching would hide all of it. → **Normalization is its own story (e12s02)** and a prerequisite for refine to be meaningful; group-level selection is unaffected.
4. **Coverage is lopsided:** Science Oddities 386 cards vs Crimes & Cons 11, Disasters 6, Internet Folklore 4. Group-level picks of the big groups are safe; narrow picks anywhere are risky.

## 5. Proposed design

### 5.1 Selection data model

```ts
interface TopicPrefs {
  /** Selected narrative groups. [] = unfiltered (show everything). */
  groups: NarrativeGroup[];
  /** Per-group refined sub-topic picks. A group with no entry (or []) = ALL of its
   *  discovery categories. Refined picks are canonical DISCOVERY_CATEGORIES names. */
  categories?: Partial<Record<NarrativeGroup, string[]>>;
}
```

**Staleness rules (owner concern #2, adopted):**

- **"All picked" normalizes back to no entry.** If the user's refined picks equal the group's full category list, save the group as unrefined — never persist N names. A category added later (e.g. the ARG one, ADR-0012) is then automatically included for that user.
- **Unknown stored names are ignored** at load and at filter time (renames/removals never crash or silently filter).
- **If none of a group's stored names remain valid, the group is treated as unrefined** (safest: show the whole group rather than nothing).
- Refined groups stay narrowed when new categories appear — that is the correct semantics of an explicit pick.

**Persistence (D3 answered): localStorage for now** — `riffle:topic_prefs`. The shape above is wire-compatible with a future server-side table (device-scoped) if we later sync picks across devices; that migration is explicitly out of scope (§8).

### 5.2 Server: feed filtering (`server.ts` / `server/feedEngine.ts` / `server/servingIndex.ts`)

- `FeedRequest` gains `topicFilter?: { groups: NarrativeGroup[]; categories?: Partial<Record<NarrativeGroup, string[]>> }`.
- Filtering runs **before** scoring, inside the serving index build/selection path — cards must match `metadata.narrativeGroup ∈ groups`; when a group has refined picks, the card's effective parent category (same `metadata.parentCategory ?? tags` fallback the stub builder uses) must be among them. **Non-canonical parents never match a refined pick** (by design); they remain reachable via group-level selection.
- **Bypass rules (D4 confirmed):** deep-link / share-pin requests always render the requested card regardless of filter. "Today's Topic" respects the filter (pick from the filtered pool). Related-topic clicks (`?topic=`) are *not* filter-enforced (user intent overrides).
- **Cadence relaxation:** the intro-card cadence rule (ADR-0006: intro at Row 0, then every N cards) assumes an unfiltered feed. Narrow filters exhaust the pool faster, so Row 0 must not re-appear mid-deck on filtered feeds — the cadence rule keys off *served* cards, and the exhaustion end-state (§5.7) replaces the Row-0 re-entry for filtered feeds.
- **Cache fingerprint (owner concern #5):** any server-side cache or batch decision keyed by selection must include a fingerprint of `topicFilter` (e.g. hash of the sorted groups + category sets). Unfiltered requests keep today's cache keys; filtered requests get their own.

### 5.3 Client: prefs store + display labels

- `src/services/topicPrefs.ts` — load/save/normalize (rules in §5.1), localStorage-backed, `FF_TOPIC_ONBOARDING`-gated.
- Short-label map for picker cards (display titles like "Historical Mysteries", not "HISTORICAL_MYSTERY"); feed card category chips keep their existing labels. **D6 recommendation: (A)** dedicated map in `curationConfig.ts`-adjacent config; the mockups already use short labels, so this is effectively settled — confirm.

### 5.4 Client: feed request wiring

- `feedService` sends `topicFilter` from the prefs store on every batch request.
- **Stale-response protection (owner concern #5, adopted):** the prefs store carries a monotonically increasing `version`. Every `/api/feed` request tags its version; on arrival, a response whose version is older than the current one is discarded. Changing prefs **aborts any in-flight request** (`AbortController`) and immediately re-requests with the new filter + bumped version. Prefetch/warm-up requests are subject to the same rule.
- **Fetch + impression suppression while an overlay is open (owner concern #4, adopted):** while the picker, editor, or end-of-picks surface is open, the client makes **no** `/api/feed` requests and logs **no** impressions/seen-IDs. Nothing renders behind the picker except a loading state — no unfiltered-content flash after CONTINUE. The first fetch happens only after the overlay closes, with the filter applied. Telemetry for cards the user never saw never enters the DCR stream.

### 5.5 Onboarding flow — trigger definition (owner concern #4, adopted)

1. First visit → existing Row-0 intro card (step 1 of 3; unchanged behavior, deep links bypass it).
2. Intro card dismissed (swiped past / tapped through) → **picker overlay opens**. The feed is not fetched or rendered while the picker is open (§5.4).
3. **CONTINUE** → save prefs → close overlay → first filtered fetch. **SKIP** → save `{groups: []}` (explicitly unfiltered, never re-prompts) → close → unfiltered fetch.
4. The picker shows exactly once per device (localStorage flag, same never-nag spirit as ADR-0006).
5. **Existing demo users are not force-onboarded** (D9 recommendation A — no retroactive overlay for established sessions; the editor + drawer remain available to them).
6. "STEP 3 OF 3" has no mocked screen — the progress chrome stays as designed; the first filtered feed experience is the de facto step 3. Flagging only; not a blocker.

### 5.6 Edit flow + discoverability (D5 = C, confirmed)

- **Top-chrome icon** (new, persistent) **and** the Saved drawer's "YOUR TOPICS" section both lead to the **editor screen** (§2.3). C covers heavy users (drawer + end-of-picks CTA) and everyone else (chrome icon).
- Editor APPLY: save prefs → bump version → abort in-flight → refetch filtered (§5.4 rules). CANCEL: discard unsaved changes ("UNSAVED CHANGES" indicator per mockup).
- Deselecting every group in the editor = show everything (`groups: []`) — the "SHOW EVERYTHING" semantic, reachable from two places.
- **D5 confirmation needed:** C as stated (icon + drawer). The mockup's drawer shows saved cards too — the drawer stays a Saved surface; only its topics section links to the editor.

### 5.7 Exhaustion end-state (D2 answered by `mobile-end-of-picks.png`)

When the filtered feed is exhausted (strict — D2-A confirmed by mockup):

- Show the end-of-picks screen: "That's the end of your picks" + copy naming the user's topics.
- **ADD A TOPIC chips: unselected groups with ≥1 serving card only** (data-driven; today that excludes LOST_INGENUITY and CELESTIAL_ODDITIES — see D11). The mockup shows "+ Lost Ingenuity" — with zero cards today, that chip must not render until harvest fills the group.
- **BROADEN YOUR TOPICS →** / **EDIT TOPICS** → editor screen. **SHOW EVERYTHING** → `groups: []` + refetch.

### 5.8 Picker trigger vs Row 0 — summary

Covered in §5.5: picker opens **after** the Row-0 intro is dismissed, **before** any feed fetch; no fetch/impressions while any overlay is open. This changes revision 1's "feed renders behind the picker" wording — see D10.

### 5.9 Telemetry

- `TOPIC_PICKER_SHOWN` {source: onboarding|editor|chrome}
- `TOPICS_SAVED` {groupCount, refinedGroupCount, subtopicPickCount, source}
- `FEED_PREFS_OPENED` {entry: chrome|drawer|endOfPicks}
- `FEED_EXHAUSTED_SHOWN` {groups, refinedGroups} — early-warning for thin-pool exhaustion post-launch.
- Existing intro/DCR events unchanged; suppression rules in §5.4 keep unseen-card impressions out of the stream.

### 5.10 Accessibility & responsiveness

- Picker/editor: AA contrast (green-on-cream states need checked contrast), chips as toggle buttons (`aria-pressed`), bottom sheet focus-trapped, Esc/back dismiss = CANCEL semantics in the editor.
- Check circle is a ≥48px target (mockup caption) and the sole select target; card body/REFINE opens the panel — keyboard users get both via one tab stop each.
- Grid: 3-col desktop → 2-col tablet → 1-col mobile; refine surface per §2.1 breakpoints.

## 6. Decisions — all answered (owner, 2026-12-16)

| # | Decision | Status |
|---|---|---|
| D1 | Flow = the attached mockups (7 screens) | **ANSWERED** — build what's mocked |
| D2 | Exhaustion behavior | **ANSWERED** — end-of-picks mockup = strict filter + CTA screen; edit-topics mockup defines the editor. (If your pointer meant something different by "edit topics", say so — the exhaustion screen is the one that resolves D2.) |
| D3 | Storage | **ANSWERED** — localStorage for now; wire-compatible shape for a later server table |
| D4 | Deep-link / Today's Topic / related-click bypass | **CONFIRMED** as recommended |
| D5 | Edit entry point | **ANSWERED — C**: top-chrome icon **and** Saved-drawer section, both leading to the editor screen. |
| D6 | Picker label map | **ANSWERED — A**: short-label map; the mockups already use short labels. |
| D7 | Count formula | **ANSWERED — A**: taxonomy-derived counts for MVP (stable). Live availability on chips (B) deferred — revisit after normalization + harvest land. |
| D8 | Zero-pick continue | **ANSWERED — A**: CONTINUE stays enabled; zero groups = unfiltered (≡ SKIP). |
| D9 | Existing demo users | **ANSWERED — A**: no forced re-onboarding; editor/drawer available to everyone. |
| D10 | PRODUCT.md "friction is the enemy" override | **ANSWERED — confirmed** with updated wording: the picker is skippable, and the feed is not fetched or rendered until the picker closes. PRODUCT.md principle-2 amendment recorded by ADR-0013. |
| D11 | Empty groups (Lost Ingenuity, Cosmic Oddities: 0 serving cards until harvest runs) | **ANSWERED — A**: hide groups with 0 serving cards from the picker and from quick-add chips; the grid is data-driven and self-heals once harvest fills them. Filling the groups is an ops action (owner-triggered harvest). |
| D12 | Normalization mappings (e12s02) | **DEFERRED as planned**: mechanical fixes need no ruling; the editorial mapping table (`Category:Pseudoscience` ×196, `Category:Impostors` ×27 cross-group, ARG names ×4, article-title parents) ships inside e12s02 for owner approval before any backfill runs. |

## 7. Mockup ↔ repo notes

- **Sub-topic counts are runtime-derived** (§2.6). Internet Folklore shows 3 in the onboarding mockups but 4 since ADR-0012 (the edit-topics mockup already shows 4) — the rules, not the literals, are the spec.
- **End-of-picks "+ Lost Ingenuity" chip** — zero serving cards today (D11: data-driven chips).
- Mockup-internal count inconsistencies ("3 OF 8 PICKED" vs "12 SUBTOPICS", "3 TOPICS · 12 PICKS") — settled by §2.6.
- Picker titles ("Historical Mysteries") ≠ feed display labels — short-label map (D6).
- `card-states.png` resolves select-vs-refine: circle = toggle (48px, both directions), body/REFINE = panel. No new mockup states needed.

## 8. Delivery plan

**Docs first (one commit, before code):**

- `specs/adr/ADR-0013` — topic-selection personalization: the D-table rulings, the normalization decision, and the PRODUCT.md principle-2 reconciliation (§5.8 wording). **Draft staged: `docs/hermes/2026-12-16/02-adr-0013-draft.md`**; pi handoff briefs: `docs/hermes/2026-12-16/03-e12-handoff-briefs.md`.
- `PRODUCT.md` touch-up (principle 2 amendment), `specs/SCOPE_LATEST.yaml` bump, epic `e12` + story specs.

**Stories (5 — normalization split out per owner, revision 1 had it inside e12s01):**

| Story | Scope | Depends on |
|---|---|---|
| **e12s01** Server feed filtering | `topicFilter` contract; filter in serving path; D4 bypass; cadence relaxation; exhaustion end-state data; cache-key fingerprint | ADR-0013 |
| **e12s02** `parentCategory` normalization | Mechanical repairs (prefix re-add, source-marker/bare-group cleanup); editorial mapping table → owner approval → archive backfill; re-measure serving set; promote the measurement into a repo script | Can run parallel to e12s01; **refine UX quality depends on it** |
| **e12s03** Client prefs + feed wiring | `topicPrefs` store (§5.1 rules); `feedService` topicFilter; request versioning + abort + stale discard; fetch/impression suppression; `FF_TOPIC_ONBOARDING` | e12s01 contract |
| **e12s04** Picker UI + onboarding integration | Card states + target split (§2.2); runtime counts (§2.6); empty-group handling (D11); SKIP/CONTINUE; trigger after intro (§5.5); telemetry | e12s03 |
| **e12s05** Edit flow + end-of-picks + Saved drawer | Editor screen (§2.3); chrome icon + drawer section (§5.6); end-of-picks screen with data-driven chips (§5.7) | e12s03, e12s04 |

**Verification:** `npm run typecheck && npm run lint && npm run test` per story; UI stories get `impeccable detect` + headless screenshots at 375/768/1440. e12s02 acceptance includes a before/after serving-set re-measurement.

## 9. Out of scope

- Server-side sync of prefs (localStorage now; shape is compatible — fast-follow).
- Account systems, cross-device selection.
- Feed ranking/scoring changes beyond filtering (relevance stays untouched).
- A step-3 onboarding screen (none mocked; §5.5 item 6).
- Deep-link restrictions for filtered users (D4: bypass stays).
- **Running harvest to fill the empty groups** — an ops action (the ADR-0010/0012 categories need a harvest pass); the picker's data-driven hiding (D11) self-heals once they fill. Owner to trigger.
- Normalization beyond `parentCategory` metadata (titles, tags hygiene stays as-is).

## 10. Risks

- **Thin pools (measured):** median 5 cards per refined pair; 15 pairs <5; 29/59 sub-topics empty. A narrow first pick can exhaust in minutes. Mitigations: end-of-picks CTA screen (§5.7), D11 hiding, e12s02 normalization, `FEED_EXHAUSTED_SHOWN` monitoring.
- **76% non-canonical parents:** refine is gutted without e12s02; group-level selection unaffected. Normalization story carries an owner-approved mapping table before backfill.
- **Empty groups:** hidden per D11 until harvest fills them; quick-add chips data-driven.
- **Principle-2 tension:** onboarding overlay vs "friction is the enemy" — resolved by skippable picker + suppressed fetch/render + ADR-0013 record (D10).
- **Mockup drift:** counts/titles derived at runtime (§2.6) + coverage tests so taxonomy edits can't silently desync the picker.
- **Stale stored names:** §5.1 rules (ignore unknown; none-left → unrefined; all-picked → unrefined).
- **Race conditions:** version-tagged requests + abort + cache fingerprint (§5.2, §5.4).