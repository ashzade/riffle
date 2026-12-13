# Growth plan: 625 → 1,000 unique topics

**Date:** 2026-12-13 · **Card:** t_e577620e · **Method:** read-only measurement (prod `GET /api/feed/health`, `SELECT`-only probes against the archive DB, `npm run archive:stats --fast`, repo logs). No code, schema or data was changed to produce this document.

The owner committed the target on 2026-12-13: **1,000 unique, interesting topics**, cards following the narrative-arch requirement, curation on the existing Gemini key. That matches the existing promise at `riffle-new-vision.md:102` ("at least about 1,000 launch-ready topics"), so this plan records a commitment of an existing promise — it adds no new scope. The commitment itself is recorded in `docs/AUDIT_REPORT.md` §5/§6 A10 and `docs/AUDIT-RESULTS.md` (card t_cc1038ce, `7eb9937`).

---

## 1. Baseline (measured 2026-12-13)

| Metric | Value | Source |
|---|---|---|
| Active topics (`archive.activeTopics`) — **the tracked target metric** | **625** | prod `/api/feed/health`; DB `SELECT COUNT(*) WHERE retired_at IS NULL` |
| Total topic rows | 1,251 | same |
| Retired rows | 626 | same |
| Servable (decked to the 5-fact floor and past the serving gate) | **549** | `npm run archive:stats --fast` → `serving servable=549` |
| Undocked active (counted, but not servable) | 76 | stats `undocked=76`; 75 rows have zero `topic_cards`, the 76th has cards below the 5-fact floor (550 active topics have cards, 549 clear the floor) |
| Prod hot-pool cards (`pool.totalCards`) | 9 | prod `/api/feed/health` |
| Distance to 1,000 | **375** | 1,000 − 625 (62.5% of target) |

**The four numbers are not interchangeable**, and the card that spawned this plan asked which one the owner means. They measure different things:

- **625 active** is what `/api/feed/health` divides by `targetScale = 1000` to report `scaleProgressPct` — the number the product already treats as "the archive".
- **549 servable** is what a reader can actually be served today (active + a real deck + past the safety gate).
- **9** is the hot in-memory JSON pool on prod, a different subsystem entirely (local dev holds 130 cards there; the audit's "130-card pool" is this metric, not the archive's).
- The audit docs' "623 active servable topics" (A10, re-measured 2026-12-13 00:52Z) is the **active** count at that hour, mislabelled "servable"; the archive grew to 625 by 16:04Z the same day. Drift flagged, not rewritten here.

This plan is written against **625 active**, because that is the metric the 1,000 target is already computed against in code. If the owner means servable, the gap is 451 and every projection below stretches by ~20%.

**Arch compliance** (the narrative-arch requirement, `riffle-new-vision.md` §5.2) is audited separately in `narrative-arch-audit.md` (card t_caf1ae31, measured 2026-12-13 against the same population): **465 of the 550 decked active topics (84.5%) are fully compliant**; the 76 undocked rows have no deck to grade. The one dominant failure class is **83 stale-tail decks** — re-syncs that left old slides attached — a write-path defect handed to rex/pi with a regression pin; new topics are arch-compliant at write time. The semantic arc (setup → turn → consequence) rests on source order + intake scoring, not a gate; details and owner decisions in that doc.

---

## 2. The "unique" half — measured, and it is already clean

Two independent methods agree:

1. The repo's own hygiene check, `npm run archive:stats --fast` → `hygiene duplicateTitleGroups=0`.
2. A direct census of all 625 active rows through the app's own dedupe key (`normalizeTopicKey`, `src/utils/textCleaner.ts`): **625 rows → 625 distinct keys, 0 duplicate groups, 0 redundant rows.**

The 2026-12-10 alias-dedupe fix (`17ac6bb`, BUG-2026-12-10T21-11-53Z, board card t_632106be — twin redirects + provenance preservation) holds: **no twins remain in the active set.** Every one of the 625 active topics is a true unique by the app's definition.

Where the redundancy actually lives is the retired half: the whole table is 1,251 rows collapsing to **675 distinct keys** (557 duplicate groups, 576 redundant rows). Breakdown by dedupe key: 117 keys are active-only, 508 keys have both an active and a retired row, **50 keys are retired-only**.

*Caveat, stated honestly:* uniqueness is measured on titles through the app's dedupe key. Two genuinely different subjects sharing a title would collapse into one — that is the key's design, not a defect found by this measurement.

---

## 3. The reactivation lever — measured ceiling is 50 topics

The ~626 non-active rows are **not** a stock of dormant good topics. Measured:

| Question | Answer |
|---|---|
| Retired rows whose title has no active counterpart (exact match) | 104 |
| …after normalization to the app's dedupe key | **50 distinct topics** |
| Retired rows carrying a real deck (≥5 fact cards) | 33 of 626 |
| Retired rows with media attached | 564 of 626 |

So reactivating *everything* recoverable adds **at most 50 unique topics — 13.3% of the 375 gap** — and most of those 50 would arrive undocked (only 33 retired rows table-wide clear the 5-fact floor). Reactivation cannot carry this plan; at best it shaves 50 off the new-topics bill.

**Why they are inactive:** 542 of the 626 retirements carry no reason stamp and 84 are stamped `duplicate_of_<id>`. The stamped ones are the Dec-09 dedupe working as designed. The unstamped majority are **alias rows** — see §4.

---

## 4. Why half of daily ingest disappears (and why it does not matter for the count)

Gross ingest looks twice the net rate: December averaged ~15 new topic rows/day (189 over 13 days) but only ~7 survived to stay active (93). The cause is structural, not a quality rejection.

`syncCardsToDatabase` (`server/contentPool.ts:1733-1786`) writes **two topic rows per harvested card**: the canonical `card.id` ("used by client for bookmarks & telemetry") plus a slugified-title alias row "to support legacy lookups". The alias row receives the same topic values but **no cards** — the `cards` insert is keyed to the canonical id. The dedupe pass then retires the alias as `duplicate_of_<canonical>`. This matches the measured shape exactly: all 84 stamped duplicate retirements have `source_name = NULL` on the retired row and a sourced surviving twin (`Wikipedia` 55, `Wikipedia (Did You Know)` 29), and every sampled pair shows the retired row with 0 cards against the twin's 9–10.

Measured confirmation:

- Of December's 79 unstamped retirements, **77 are card-less non-canonical rows** (60 slug-of-title + 17 other, 0 decked, 0 with a source); only 2 were real `wiki-dyk-*` decks.
- All-time: **403 of the 542 unstamped retirements are slug-of-title rows with zero cards.**
- Every sampled duplicate pair shows the retired row with 0 cards and the surviving twin with 9–10.

**Consequence for the plan:** the alias mechanism burns roughly half of each day's ingest rows and produces the 75-row undocked residue, but it adds **zero** unique topics and removes none either. The net rate in §5 is measured on the active count itself, so it is immune to this noise. Stopping the alias mint (or retiring the alias at mint time instead of a later dedupe pass) is a hygiene/efficiency ticket, not a growth lever — flagged for the owner, not actioned here.

---

## 5. The growth rate and the projected finish date

Net active topics gained, measured from the archive's own daily trajectory:

| Window | Change | Rate |
|---|---|---|
| 23-day (2026-11-20 → 12-13, since the stable post-dedupe base) | 469 → 625 = +156 | **6.78 / day** |
| 14-day (2026-11-29 → 12-13) | 518 → 625 = +107 | **7.64 / day** |
| 7-day (2026-12-06 → 12-13, most recent) | 568 → 625 = +57 | **8.14 / day** |

The rate is rising slightly, not decaying — the Nov-18/19/20 mass dedupe (465 retirements in three days) is long behind us and December's churn is alias cleanup (§4).

**Projection to 1,000 (gap = 375):**

| At | Days | Finish |
|---|---|---|
| 6.78/day (conservative, 23-day) | 55 | **2027-02-06** |
| 7.64/day (14-day) | 49 | **2027-01-31** |
| 8.14/day (recent) | 46 | **2027-01-28** |

**Working estimate: late January to early February 2027 — about seven weeks — at the current rate, with no intervention.**

Headroom check: the harvest is configured for `TARGET_NEW_CARDS = 36` new cards per 24h refresh (`PER_GROUP_CAP = 9`, 3 pages walked per category, `server/contentPool.ts:1843-1854`). Observed net yield is 8.1/day = **23% of that ceiling** (8.14 ÷ 36). Reaching the ceiling would finish in ~10 days (2026-12-23). Whether the ceiling is reachable is the one open measurement this plan could not settle read-only: it depends on whether unseen candidates remain in the walked Wikipedia categories, or whether the dedupe is rejecting most of what the walk finds. That needs a harvest-side probe before any throughput change is scoped.

---

## 6. The "interesting" half — what the gates already enforce

Three separate gate layers exist. **Only one of them can decline a topic, and it is not the one people assume.**

| Layer | Gate | What it rejects | Effect on the 1,000 count |
|---|---|---|---|
| **Archive ingest** (Gemini curation) | `server/aiCurator.ts`, documented in `docs/v2/ai-topics-curation.md` | Only `{"skip": true}` declines a topic. Every failure — no API key, curation off, HTTP 429/503/400, a reply that is not the JSON it asked for, or facts all rejected by grounding — returns a value instead of throwing, and the deterministic card lands anyway | **Not a supply constraint.** An outage cannot shrink the archive; `skip:true` is the only decline path and it requires a working model making a judgement |
| **Archive hygiene** | hook ≤45 words (`riffle-new-vision.md` §5.2), safety sweep (living-person probe + complete categories), duplicate-title dedupe | Today: 2 hooks over the cap ("Great Mull Air Mystery" 46w, "Baltic Sea anomaly" 46w); 2 living-person-unverified flagged by the fast scan ("Killing of Bert Atienza", "Lee J. Rountree"); 0 duplicate titles | Trims a handful per sweep. Not the constraint |
| **Deck pipeline** (`riffle-pipeline`) | Stage-1 curation (`config/default.yaml`): `min_words: 1500`, `min_sections: 3`, `score_threshold: 7` of 10, `max_candidates_per_source: 50`, sources `featured`/`good`/`pageviews`. Then the Conformity Gate + E-CARD rules on narrative shape | Whole articles (stage 1), then decks (stages 4–8) | **Rejects decks, not archive topics.** A rejected deck never removes a row from the count |

Measured yield of the pipeline's interestingness gate — `riffle-pipeline/out/loop/assessments.jsonl`:

- **369,997 assessments over 48 distinct articles** (≈7,700 re-scores per article — the loop keeps re-judging the same well).
- **81 kept** at score ≥7 → **0.02% yield**. 318,291 below threshold, 51,620 prefiltered, 3 score failures, 2 fetch failures.
- Top rejection causes: "too short: 1354 words < 1500" (26,605) and "living person" (25,015).
- Score distribution of what was scored: 2 → 141,793 · 3 → 159,936 · 4 → 14,941 · 5 → 1,621 · 7 → 67 · 8 → 3 · 9 → 8 · 10 → 3.
- **2 decks have ever been published** (`out/published/`: chernobyl-disaster, jesus).

Publication itself is proven working end-to-end (card t_41705b2a: the 2026-12-13 03:42Z pass published the jesus deck, 18/18 cards, quality 7.45). The constraint is **candidate supply, not the gate or the machinery**.

### Does reaching 1,000 require loosening or tightening a gate?

**No — not for the count.** The 1,000-topic target is computed against `archive.activeTopics`, which is fed by the Wikipedia category harvest and the DYK/APOD/DPLA pre-narrated sources. None of the three gates above sits on that path in a way that limits volume: curation cannot block supply, hygiene trims a handful, and the pipeline's strict gate rejects decks rather than topics. **Reaching 1,000 is a throughput question, not a standards question.**

**But there is a second reading of the owner's words, and it changes the project.** If "1,000 unique, **interesting** topics" means 1,000 topics that would survive the pipeline's own interestingness bar (score ≥7, narrative-arch decks), then the current candidate well is exhausted at 48 articles and a 0.02% yield — that is a candidate-sourcing project of a different order, not a throughput tweak. **This is flagged for the owner and has not been acted on.**

---

## 7. Recommendation

**Option A (recommended) — grow the count, keep every gate, fix throughput.**
Hold the definition at `archive.activeTopics` (the metric the code already targets), keep all three gate layers exactly as they are, and spend the effort on harvest throughput: probe why net yield is 23% of the configured 36/refresh ceiling, then widen candidate discovery if the probe says candidates remain. Add the alias-row hygiene ticket separately (§4) so the active count stops carrying 76 undocked rows and the dedupe pass stops doing redundant work.
*Projection:* **2027-01-28 → 2027-02-06** at today's rate; materially earlier if the ceiling probe finds headroom.
*Pros:* no quality regression, no new scope, lands the existing promise on a date. *Cons:* the servable number (549) grows more slowly than the count unless docking keeps pace.

**Option B — redefine 1,000 as pipeline-qualified topics.**
*Pros:* matches the strictest reading of "unique, interesting". *Cons:* requires sourcing thousands of new candidate articles to feed a well that has yielded 81 keeps from 48 articles; the finish date is not estimable from anything measured here, and it abandons the 625 topics already in the archive.

**Option C — A now, B as a later quality campaign.**
Grow the count to 1,000 on Option A's timeline, then run the pipeline-qualified bar as a separate effort against the existing 1,000 rather than as the definition of growth.
*Pros:* the promise lands on a date; the quality bar is still pursued. *Cons:* two projects instead of one.

**Not recommended: reactivation as a primary lever.** Measured ceiling is 50 unique topics (13% of the gap), mostly undocked. Worth a cleanup pass at most.

---

## 8. Open decisions for the owner

1. **Which metric is "1,000"?** Active archive (625 today, the code's target), servable (549), or pipeline-qualified (81 keeps ever)? The projection, the finish date and the effort all change with the answer.
2. **May the harvest throughput probe run, and may a throughput change follow it?** Read-only probe first; any code change goes to rex/pi per the standing rule.
3. **Alias-row hygiene:** stop minting the duplicate slug row (or retire it at mint)? Adds zero topics; removes ~half of daily row churn and the 76-row undocked residue.
4. **The two hook-length and two living-person hygiene flags** from today's fast scan: fix via rex/pi, or accept?

---

## 9. Reproducing these numbers

All probes were `SELECT`-only against the archive DB and left no trace in the repo or the data dir.

```
npm run archive:stats -- --fast          # size / decks / depth / hygiene / safety / serving
GET https://smartscroll-1rej.onrender.com/api/feed/health   # active / total / pool / gaps
```

DB-side measurements (daily trajectory, dedupe-key census, retirement provenance, id-scheme split, undocked profile) ran as throwaway `SELECT`-only scripts under a scratch `DATA_DIR`; none is committed, and none wrote to the archive.
