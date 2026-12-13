# Narrative-arch compliance audit

**Date:** 2026-12-13 · **Card:** t_caf1ae31 · **Method:** read-only `SELECT`-only probes against the archive DB (scratch scripts, `max: 2` pool for Supavisor session mode) + code/history reading. No code, schema or data was changed to produce this document.

The owner requirement (2026-12-13): every card must pass the narrative-arch test. Canonical spec: `riffle-new-vision.md` §5.2 (P0) — hook card ≤45 words, image-forward; ≥5 fact cards, each with its own relevant image (an unrelated image never fills the gap); cards follow a narrative order (setup, turn, consequence) rather than a list of unrelated facts; each card shows the topic title.

Population per the growth plan (`growth-plan-1000-topics.md`, `24b1086`): **625 active / 1,251 total / 626 retired**, re-measured and unchanged at audit time. **550 active topics have deck cards; 549 clear the 5-fact floor** (= the `servable=549` line). The 76 undocked rows (75 with zero cards, 1 below the floor) have no deck structure to grade and are reported separately, not as arch failures.

---

## 1. Verdict

**465 of 550 decked topics (84.5%) are fully compliant** with every structural arch rule. The single dominant failure class is **83 stale-tail decks (15.1%)** caused by a re-sync write-path defect — not by curation or the pipeline gates. Every rule except that one passes at ~100%:

| Arch rule (§5.2) | Measured | Status |
|---|---|---|
| Hook card at deck position 0 | 550/550 | ✅ |
| No duplicate hooks | 0 violations | ✅ |
| Hook ≤45 words | 548/550 (2 at 46w) | ⚠️ 2 legacy flags |
| ≥5 fact cards | 549/550 (1 below floor) | ⚠️ 1 fixture-like row |
| Hook image-forward | 550/550 have media (342 image, 208 video) | ✅ |
| Fact cards carry their own image | 3,539/4,541 (77.9%); 1,002 text-only | ✅ by spec — §5.2 allows a well-designed text card when no relevant image exists. Coverage is measured; *relevance* is not DB-verifiable (confirming it needs content review, out of this audit's scope) |
| Summary/takeaway closes the deck | 466/550 | ❌ **83 stale-tail decks + 1 no-summary row** |
| Each card shows the topic title | Render-side contract; pinned by `tests/feedDeckSurfaceRender.test.ts` (hook + summary name the topic) and the fact-headline fallback `${topic.title} — Detail N` (`server/archiveDeck.ts:281`) | ✅ (code, not data) |

Hook word distribution (the 550 decked topics): 9 at ≤10w, 359 at 11–30w, 179 at 31–45w, **2 at 46w** — the over-cap pair is exactly the growth plan's flag ("Great Mull Air Mystery", "Baltic Sea anomaly"; the plan binned all 625 active rows, this audit bins the 550 with decks, so the bucket totals differ), plus 1 hook with an empty body (the Mauveine fixture row, §4.3).

## 2. The stale-tail defect (83 topics)

**Symptom in data:** summary slides sitting mid-deck, followed by more fact slides and sometimes further summary slides. 89 summary slides sit at non-final positions across the archive; 83 active topics are affected (76 with two summary slides, 6 with three, 1 with a single summary that is not last). **All 83 are inside the servable set** (≥5 facts, active) — readers can be served these decks today.

**Evidence of the mechanism** (topic "Jersey Devil", 12 slides): slides 0–8 are a clean deck (hook, 7 facts, summary). Slides 9–11 are a stale tail: two fact slides whose bodies **exactly duplicate** slides 6–7, plus an old summary. 53 of the 83 affected topics carry exact duplicate bodies across slides. The pattern is consistent across the cluster: a re-sync wrote a **shorter** deck over the same `(topic_id, slide_index)` keys and the rows beyond the new deck's length survived.

**Root cause (code):** `ArchiveStore.upsertCards` (`server/archiveStore.ts`) upserts `topic_cards` with `onConflictDoUpdate` on `(topicId, slideIndex)` and **never removes slide rows beyond the incoming deck's length**. When a topic is re-synced with fewer facts than a previous version (fact counts change between harvests/curation passes), the old tail — old facts and an old summary — remains attached. The write order itself is sound: `cardToDeckSlides` always emits hook@0 → facts → summary last, and that order is unit-pinned (`tests/archiveStore.test.ts`).

**Reader impact:** `archiveDeckToCard` (`server/archiveDeck.ts`) rebuilds a served deck from **all** stored fact slides, so affected topics serve duplicate fact cards near the deck end, and takeaways are taken from the **last** summary slide — which for these topics is the stale one. Mid-deck summary slides do not render as cards (the client appends its own Key Takeaways card via `buildTopicDeck`), so the visible symptoms are duplicated facts, a longer-than-curated deck, and possibly stale takeaway text.

**Vintage:** 76 of 83 are November Wikipedia harvests, 6 November DYK, 1 December Wikipedia, 0 December DYK — the defect clusters in the early harvest era and is nearly absent from the newest vintage, but the write path that allows it is unchanged and can recur on any re-sync.

## 3. Enforcement assessment — does a section-contract pass equal arch compliance?

**No. They are two different layers, and only one of them is gated.**

**Structural arch (hook → facts → takeaway order, ≥5 facts, media policy):** enforced at write time by `cardToDeckSlides` and pinned by unit tests. Every newly published topic is structurally compliant **on first sync**. The only measured violation class is the re-sync stale tail (§2) — a write-path defect, not a gate gap — plus the 2 legacy over-cap hooks and 1 fixture-like row.

**Semantic arch (setup → turn → consequence *within* the facts):** **not enforced by any gate.** What actually guarantees it today:

- Facts are stored in **article source order** (`reorderFactsToSourceOrder`, `server/contentPool.ts:1089`), and the hook is the article's narrative opening (`buildArticleChapters`, `server/chapterExtraction.ts`) — Wikipedia prose is roughly chronological, so source order *is* the current narrative mechanism.
- Pipeline side (deck path, not the archive harvest): the curate stage scores **narrative potential** (conflict/surprise/stakes; "if you cannot name the moment the article turns" scores low) and gates at ≥7; the planner prompt asks for a per-chapter `arc_note` (setup / rising tension / turning point / resolution), but `arc_note` is **never validated**; `validate_deck`/`check_plan` enforce verbatim fidelity, source order, card-1 rules (E-CARD-004/008/009) and chapter counts — structure, not narrative progression.
- A deterministic arc engine exists — `orderFactsChronologically` in `server/chronology.ts` classifies each fact background → event → outcome (keyword heuristics + positional prior) and re-orders — and it is unit-tested (`tests/chronologyArc.test.ts`). **It is wired into no production path**: it was deliberately unwired from the harvest in `900fe34` (2026-11-17, "Phase 2 (strict): narrative-ordered content"), which replaced keyword re-ranking with article-order chapter extraction. Measured: **0 of 550** active topics carry `arcStage` metadata. The engine is tested-but-dormant.

So: a deck that passes the Conformity Gate is verbatim, source-ordered and structurally sound — but nothing in the system *verifies* setup→turn→consequence progression. The honest statement is that arch compliance today rests on source order + intake scoring, with the structural layer gated and the semantic layer ungated.

## 4. Actions

**Landed with this card (docs):** this audit + a cross-reference in the growth plan (§1), so the growth numbers and the arch numbers live side by side.

**Handed to rex/pi (code, one bug-fix story):** make archive sync replace the **whole** slide set — a re-sync must not leave rows beyond the incoming deck's length — and pin it with a regression test (re-sync a topic with a shorter deck; assert the stored slides are exactly the new set, hook@0, no mid-deck summary). Bug doc + registry entry per repo convention. This is the "arch gate" the growth-batch card (t_1668a5a6) waits on: new topics are already compliant at write time; the fix closes the re-sync drift so growth cannot erode it.

**Owner decisions (flagged, not actioned):**

1. **Retrofit the 83 stale-tail decks?** A re-sync/cleanup pass would rebuild their slides from current card data (the §4 fix makes the next re-sync clean). Cost: touches 83 servable topics' stored decks. Alternative: accept — the visible symptom is duplicate facts near deck end, and the vintage is concentrated in November harvests.
2. **Wire `orderFactsChronologically` (semantic arc sort) or keep the source-order guarantee?** `900fe34` chose article order deliberately; re-wiring the tested engine is a product decision, not a defect fix. If kept unwired, the engine + its tests should get a comment recording the ruling so it is not mistaken for a broken wire later.
3. **"Mauveine" (`budget-weak-1`):** a hook-only row with a fixture-shaped id sitting in the active archive — retire it, or deck it? It is the sole sub-5-fact and sole no-summary topic.
4. **The 2 over-cap hooks (46w each)** — the same flags the growth plan §8.4 already carries: rewrite via curation or accept.

## 5. Reproducing these numbers

All measurements were `SELECT`-only against the archive DB (`SQL_HOST`/`SQL_USER`/`SQL_PASSWORD`/`SQL_DB_NAME` from `.env`, `max: 2` pool, TLS with the bundled CA) and ran from throwaway scratch scripts; none is committed and none wrote to the archive. Queries: population counts; per-topic slide-type sequences (`string_agg(card_type, ',' ORDER BY slide_index)`); summary-position and duplicate-body analysis; hook word buckets (`width_bucket` over `array_length(string_to_array(btrim(body),' '))`); media coverage by `card_type`; `arcStage` coverage via `metadata->'deckExtras'->'facts'`. Code-side claims cite file:line on main at `24b1086`.