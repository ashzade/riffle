# Documentation analysis (re-run 2026-12-06, grounded in docs/v2/)

Scope: every file in `docs/v2/` (11 docs + 8 phase guides) plus the layers around
it (PRODUCT.md, specs/product/, docs/WORKFLOWS.md). Method: read each doc, then
verify doc-vs-doc and doc-vs-code contradictions against the code at HEAD
`bdc2843`. Nothing here is taken on faith from a doc; every "status" claim below
was checked today.

## 1. Document inventory & authority

| File (docs/v2/) | Date | What it is | Authority |
|---|---|---|---|
| `riffle-new-vision.md` | Nov 17 (draft) | V1 PRD: personas, P0/P1 requirements, content rules, success metrics (§7), risks (§8) | Product intent; superseded by PRODUCT.md where they conflict |
| `v2-feedback.md` | Nov 19 | "V1 Vision Alignment Plan" with the owner's confirmed decisions (full V1 scope, keep IntroCard, content-note tier, Dive deeper on takeaways card only, keep attribution links, keep media credit as-is) | Decision record — these are confirmed choices |
| `v2-categories.md` | Nov 19 | Category changes: cryptids → CULTURAL_LORE; reconcile two category lists; DISCOVERY_TARGETS weighting effect; subcategory walk; new groups proposed (CRIME_AND_DECEPTION, DISASTERS_AND_FAILURES); watch items (living-person risk, title gates, sensitivity, skip conspiracy theories) | Content-strategy proposal |
| `chunking-rules.md` | Nov 21 | Card chunking contract (§A sentence integrity, §B flow + repair order + reassembleProse, §C acceptance checks, §D named regression cases) | Implementation contract; matches `tests/chunkingRules.test.ts` |
| `v1-gap-audit-and-plan.md` | ~Nov 21-24 | Vision gap audit: state-of-play table (stale snapshot), findings F-01/F-02/F-03 — all marked ✅ IMPLEMENTED with landing details and test names | Historical gap record; its numbers are snapshots, not current |
| `riffle-spec-concise.md` | Nov 23 | Condensed pipeline spec (phases 1-7 build order) | Same contract as the full spec below |
| `riffle-deck-pipeline.md` | Nov 23 | Full pipeline spec: hard constraints (index-only verbatim), stages 1-9, failure codes, §9.3 metrics, §9.4 decision thresholds, engineering reqs, acceptance, two settled design decisions (hook = teaser above deck; light rewriting deferred until §9.4 thresholds breach) | Pipeline contract |
| `riffle-deck-app-bridge.md` | Nov 23 | The pipeline→app seam: §8 document shape, provenance marker as write-lock, import gates, rate-limit buckets (LIMIT_POLICIES), loop ledger/budget, four deliberately-open gaps | Seam contract |
| `riffle-deck-pipeline-audit.md` | Nov 24 | Spec-vs-implementation audit: P0 #1-4, P1 #5-8, delivery gaps, 3-phase fix plan | Audit record — re-verified today (§4 below) |
| `ai-topics-curation.md` | Nov 24 | App-side Gemini usage: one call site (`server/aiCurator.ts`, two flash models pinned by `aiModels.ts` + `tests/aiModels.test.ts`), failure matrix (never throws; `fallbackReason`; `{"skip": true}` is the only path where a topic disappears), mediaJudge removed as dead code | Operational record |
| `phases/phase_0..7` | Nov 24 | Sequential implementation index + 7 phase guides (archive schema, ingestion/safety, feed ranking/dwell, reader UX, related/bookmarks, backfill/QA, launch scale/ops) | Execution plans — partially superseded by what actually landed |

Surrounding layers: `PRODUCT.md` (canonical product schema, impeccable-managed) +
`specs/product/{VISION,SCOPE,GLOSSARY}_LATEST.yaml` are the canonical product
record; `docs/WORKFLOWS.md` survives at the docs/ top level. The code is the
final arbiter of as-built behavior; where docs disagree with code, §3 records
the disagreement rather than picking a winner silently.

## 2. Workspace anomaly (flagged, not acted on)

20 tracked docs are deleted from the working tree (unstaged, `D` in git status)
as of 2026-12-06 evening: `prd.md`, `riffle_prd.md`, `feed.md`, `media.md`,
`media-audit.md`, `media-fetching.md`, `media-gap-engine.md`,
`media-implementation-plan.md`, `media-improvements.md`, `media-reporting.md`,
`card-implementation.md`, `card-narrative.md`, `mixed-media*.md` (3),
`mixed-topics.md`, `more-media.md`, `content_sourcing_prd.md`,
`implementation-plan.md`, `pre-narrated-sources-plan.md`,
`riffle-improvements.md`, `riffle-ux-ui-fixes.md`, `riffle-v2*.md` (2),
`topic-engine.md`. They existed at session start and git was clean for docs/
then. Consequences: PRODUCT.md's "Evidence on Hand" cites `docs/prd.md` and
`docs/riffle_prd.md` (now broken citations), including its note that prd.md's
"no generative AI" claim is superseded. Not restored — deletion may be
intentional cleanup, and `git restore` is hook-blocked per AGENTS.md anyway.
Awaiting owner decision.

## 3. Contradictions found (doc-vs-doc, doc-vs-code) — with evidence

**C1 · Dwell-time weighting — brand commitment vs shipped ranking.**
`PRODUCT.md`: "the ranking model assigns **zero weight to dwell time**";
`VISION_LATEST.yaml` ethics: "Zero ranking weight on dwell time." But
`phases/phase_3` task 1 plans "Replace `weight: 0` on dwell time with calibrated
engagement scoring", and the code follows the phase doc: `server/qualityScore.ts:74`
has `dwell: 0.2, // active reading dwell (calibrated)`, with comments citing
"V1 blend (docs/v2/phase_3 task 1): active reading dwell is a primary [signal]"
and a viewability gate ("impressions can't inflate it — this is what makes dwell
safe to rank on"). **Verdict:** code implements phase_3; the two canonical docs'
zero-weight claim contradicts shipped behavior. High-stakes: this is a stated
brand commitment ("Optimization ethics"). Owner must reconcile — update
PRODUCT.md/VISION to describe the calibrated active-dwell signal, or remove the
weight.

**C2 · Sensitive-subject safety policy — content-note tier vs hard ban.**
`riffle-new-vision.md` §6.3 and `v2-feedback.md` (confirmed decision): violence/
atrocity/death topics are allowed **with a content note + no graphic imagery**.
`phases/phase_0` guardrail #2 and `phase_2`: "Zero topics categorized as
violence, atrocity, or death (**no content-note exceptions**)" — hard ban. The
code implements the tier: `server/eligibility.ts` has a "sensitive-subject
advisory tier (allowed with contentNote + no graphic media)" including
mass-casualty disaster categories, and `contentNote` appears in 5 server modules.
Yet `phase_7` reports retiring "Sture Bergwall" with
`retireReason: 'safety_review_violence_text'` explicitly because "the strict
guardrail (master index #2 … no content-note exceptions) wins". **Verdict:**
direct policy conflict; the live code says tier, the phase docs say ban, and at
least one review decision applied the ban. Owner must declare the current policy;
tests should pin whichever wins.
**Resolved 2026-12-07 — owner ruled the content-note tier (option A).** Recorded
in `specs/adr/ADR-0004-sensitive-subject-content-note-tier.md`; phase_0 #2 and
phase_2 guardrails carry supersession banners; the tier tests
(`tests/phase2.test.ts`, `tests/v1Audit.test.ts`) were re-run green. "Sture
Bergwall" re-adjudication is a pending owner content call (see ADR-0004
Consequences for the restore path).

**C3 · Revision provenance — three-way conflict.**
`phases/phase_0` #3 and `phase_1`: "Do not capture, store, or display source
article revision IDs." But `riffle-deck-pipeline.md` §8 mandates `revision_id`
in every published document ("Wikipedia's license requires attribution and
share-alike"), and the bridge maps `revision_id + source_url → id (sha256)` so
"a re-cut at a new revision is a new card". Meanwhile `v1-gap-audit` lists
"Recorded source version stored anywhere: **none**" as a gap against vision §6.4
P0 ("built from a specific, recorded version"). **Verdict:** pipeline stores
revisions; app-side phase docs forbid storing them; vision requires them.
Likely resolution: pipeline keeps `revision_id` (license requirement), the
app-archive "no provenance" guardrail is about archive columns — but nobody has
written that down.

**Resolved 2026-12-07 — owner directed the fix ("let's fix it").** Recorded in
`specs/adr/ADR-0005-source-revision-provenance.md`: the "no provenance"
guardrails are rescoped — they ban dedicated archive columns and parsing-time
leakage, not recorded provenance — and imported pipeline cards record
`metadata.sourceRevisionId`, closing vision §6.4's P0 for the curated path. The
pipeline spec's license rationale is corrected there: CC BY-SA does not
literally require a revision ID; the revision's value is attribution durability
and re-cut semantics. The "likely resolution" above is now written down.
App-side storage plus the reader affordance are the companion implementation
change.

**C4 · Intro card cadence — PRODUCT.md is stale.**
`PRODUCT.md`: "full-screen intro card (14-day return cadence)". `phase_4`:
"remove the 14-day return timer that re-showed onboarding" — first-visit only.
Code: `src/App.tsx:143` "Evaluate the first-visit-only intro cadence". Gap
audit lists "first-visit-only intro and zero tip nags" as matching vision.
**Verdict:** code + phase_4 agree (first-visit-only); PRODUCT.md's cadence claim
is stale. Fix PRODUCT.md (impeccable-managed — edit through its schema).

**C5 · Deck-size numbers measure different layers, and one doesn't match code.**
Vision §5.2: fact cards "at least 5 per topic, usually 5–10". `phase_2`: 5–8.
Pipeline spec: target 12–30 cards per deck. `PRODUCT.md`: "deck capped at 19
fact cards + hook + summary". Code: `MAX_FACTS = 10` (`server/textUtils.ts:23`)
caps app-chunked decks; bridge: pipeline decks ride whole via the provenance
marker (28-30 slides observed), exempt from the trim. **Verdict:** the 5-10 /
12-30 / 10 / whole-deck numbers are each about a different layer, but
PRODUCT.md's "19" matches no constant I found. Reconcile or annotate which
number governs which layer.

**Resolved 2026-12-07 — owner ruled ("Go with A").** Recorded in
`specs/adr/ADR-0007-deck-size-numbers.md`: deck size is governed per layer —
app-chunked decks 5–10 facts (floor/cap in `server/textUtils.ts:16-23`, pinned
by tests), pipeline-published decks 12–30 target riding whole via the
provenance marker — and PRODUCT.md's "19" is an inherited figure that matches
no constant, test, or data state at any commit (first appearance `fc4104f`,
Nov 12; the pool's largest deck there held 10 facts). PRODUCT.md, the Hermes
README, and the test matrix are corrected; no code change.

**C6 · The "no generative AI" citation is now a ghost.**
PRODUCT.md notes `docs/prd.md` claims "no generative AI" and is superseded by
`docs/riffle_prd.md` + the real `@google/genai` dependency. Both cited docs are
among the deleted files (§2). `ai-topics-curation.md` confirms live Gemini use
(one call site, two flash models, pinned by tests). **Verdict:** the claim is
dead; the supersession note cites files that no longer exist in the tree.

Also noted: `v1-gap-audit`'s intro says "A, B, C and K are launch blockers" but
its findings are numbered F-01..F-03 — a stale internal reference from an
earlier numbering scheme.

## 4. Pipeline audit status, re-verified today (2026-12-06)

`riffle-deck-pipeline-audit.md` (Nov 24) vs current code:

| Audit item | Status today | Evidence |
|---|---|---|
| P0#1 E-CARD-006 / truncation deadlock | **FIXED** | `validate.py` now splits `hard_min` (explicit `min_cards` mode) from `target_min` and emits `W-CARD-026` flag between them — exactly the recommended fix; config still 12/8/5 |
| P0#2 E-LEDE-004 vs E-CARD-901 + rules.py ID collision | unverified | deep Python trace not done; treat as open until checked |
| P0#3 judge-veto bypass (`_corroborated` / `kept_despite_complaint`) | **OPEN** | still present in `repair.py` (~lines 202, 642) |
| P0#4 v1Alignment typecheck failure | **FIXED** | typecheck clean today; `MEDIA_LOAD_FAILED` is now a valid telemetry literal (commit 96d54ff) |
| P1#5 diagnostics revision cache key + prompt drift | unverified | treat as open |
| P1#6-8 event-log/metrics accounting, judge prompt card-1 clause | unverified | treat as open |
| Delivery: `scripts/setup-riffle-pipeline.sh` missing | **FIXED** | file exists now |
| Delivery: `config/golden-baseline.json` missing | **OPEN** | `riffle-pipeline/config/` holds only default.yaml + golden.yaml |
| Delivery: `pro_model` is gemini-3.6-flash, not a Pro model | **OPEN (acknowledged)** | `default.yaml:9-10` + comment; decision pending |

Implication for the test matrix: the open items are ready-made failing-test
candidates (TDD per CONVENTIONS: write the failing test first, then fix).

## 5. Stale numbers — do not cite as current

- `v1-gap-audit` state-of-play table (918 total / 508 active topics, 107
  feed-servable, 55% fact cards with images, 28 media-less hooks, 139 video
  slides, 94 missing source attribution) — snapshot ~Nov 21-24.
- `phase_7` close: 373 active (273 full-deck, 115 with chapters, 279 with 3+
  related, 0 dupe groups, 0 safety flags); phase_6 start: ~305.
- For a fresh number: `npm run archive:stats` (needs the DB or the JSON
  snapshot). Any figure quoted in UI or marketing must still come from live
  telemetry or be labelled sample/demo (PRODUCT.md rule).

## 6. What docs/v2/ adds to the three artifacts (applied)

- **01 (build/verification):** deck:e2e (network-required, not in CI), golden
  record/compare gate, loop ledger semantics, LIMIT_POLICIES bucket table,
  RIFFLE_PUBLISHED_DIR ↔ RIFFLE_DECK_DIR agreement, DECK_AUTOREIMPORT defaults.
- **02 (tests):** new section G — bridge import gates + write-lock + provenance
  marker (honoured in two places), content-hash fast path with slide-count
  check, rate-limit bucket regression via deck:e2e, chunking §D named
  acceptance cases (Wearside Jack, Tichborne, Sheng Long, Firmament), and the
  open pipeline-audit items as failing-test candidates.
- **03 (research):** the owner's own risk register (vision §8) as the accepted
  competitive frame, vision §7 metrics as the benchmark set, and
  v2-categories positioning angles (cryptids→lore, proposed crime/disaster
  groups, deliberate conspiracy-theory skip).
