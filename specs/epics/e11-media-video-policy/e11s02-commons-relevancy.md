# Story e11s02 — Stricter Commons relevancy (R5–R7)

**Epic:** e11-media-video-policy · **Spec:** `specs/tech-architecture/media-video-policy.md` §3B (R5–R7), §5 tests
**Type:** fix (relevancy policy) · **Risk:** P1 (sourcing quality, no interface changes) · **BCPs:** 3
**Critic pass:** read-only architect-critic audit (agent_team CLI unavailable in
this environment — critique run in-parent per AGENTS.md fallback; scout-critic
findings folded in before implementation).

## Context

Off-topic Commons footage is the epic's W5 hazard. Three gaps remain after
e11s01 (which made every video carry a real duration or die):

1. The Commons video name gate is `coverage < 0.34`
   (`server/mediaSources/commons.ts:121`) — weak for multi-token topics — and
   the disambiguator is a score BONUS only (`server/mediaQuery.ts:151-162`),
   so "Pizzagate conspiracy theory (film)" happily serves generic
   "conspiracy theory" footage.
2. The entity's own P10 video is `trusted`: exempt from the name gate AND
   forced to `features.relevance = 1` (`lookupEntityMedia` part 1,
   `commons.ts` ~line 215), and unknown dimensions pass the resolution floor
   (`meetsKindFloor` line 109: `if (!w || !h) return true`). A mislinked or
   low-res P10 therefore beats every image without earning it.
3. `commonsCategory` is used for an images-only structured rung
   (`lookupEntityMedia` part 2) and as a plain-text ladder rung
   (`buildQueryLadder` parent), but the video search itself is never
   `incategory:`-scoped — the highest-precision Commons video signal is unused.

**Decision (2026-12-09, §3B):** R5 raises the gate to 0.5 for VIDEOS only
(images keep 0.34 — the fallback ladder depends on it); R6 withdraws P10
privileges for videos specifically (P18 images keep trusted relevance);
R7 scopes video search by category before falling back to the plain ladder.

## Zoom-out check (existing modules)

- **`server/mediaSources/commons.ts`** — purpose: Tier-1 video / Tier-4 image
  sourcing from Commons (query-ladder `search()` + entity `lookupEntityMedia()`).
  Callers: `mediaResolver.ts` (adapter fan-out; `lookupEntityMedia` after
  Wikidata entity resolution). Contracts: returns `MediaCandidate[]`; hard
  gates (license/resolution/duration/unsafe) stay owned by `passHardGates` —
  adapters only pre-filter (the R3 adapter-duty pattern from e11s01).
- **`server/mediaQuery.ts`** — purpose: tokenization, query ladder, name
  coverage. Callers: all media adapters + `mediaResolver.ts`. Contracts:
  `nameCoverage(text, cleanTokens, disambTokens) → { coverage, bonus }` —
  this story adds `matchedDisamb` to the return (additive; existing callers
  ignore it).
- **`server/mediaScoring.ts`** — purpose: hard gates + cross-tier scoring.
  Contracts: `meetsKindFloor(kind, w?, h?)` — unknown dims fail OPEN for all
  kinds today; this story does NOT change that for images or non-P10 videos
  (R6 withdraws pass-through for P10 videos specifically, enforced
  adapter-side, not by changing the shared floor).

## Requirements (delta tags)

#### MODIFIED: Commons video name gate is stricter (R5a)
**Before:** a non-trusted Commons video is rejected when `coverage < 0.34`.
**After:** rejected when `coverage < 0.5` (named constant
`COMMONS_VIDEO_COVERAGE_GATE`). Images keep the 0.34-feeding behavior
(gate is video-kind only, unchanged).

#### MODIFIED: Disambiguator is a hard requirement for Commons videos (R5b)
**Before:** disambiguator tokens only add a score bonus
(`nameCoverage` returns `bonus`); a video matching zero disambiguator tokens
passes the name gate on clean-token coverage alone.
**After:** when `topic.disambiguator` is present, a non-trusted Commons video
matching **zero** disambiguator tokens is rejected. `trusted` (entity P18/P10)
stays exempt — R6 governs P10 separately. `nameCoverage` gains `matchedDisamb`
(raw count) in its return; no caller semantics change.

#### MODIFIED: Entity P10 videos are not privileged winners (R6)
**Before:** P10 video candidates are trusted (name-gate exempt), forced to
`features.relevance = 1`, and pass the resolution floor with unknown
dimensions (`meetsKindFloor` fail-open).
**After:** P10 **video** candidates (a) satisfy R1 via `passHardGates` —
already true since e11s01, pinned by test here; (b) are rejected adapter-side
when dimensions are unknown OR below the 640×360 video floor (reuses
`meetsKindFloor('video', …)` + explicit unknown-dims reject, per the R3
adapter-duty pattern); (c) keep computed relevance — the forced
`features.relevance = 1` applies to P18 images only, so P10 videos must clear
the video-prefer floor (`videoPreferThreshold`, default 0.6) on computed
score.

#### MODIFIED: Video search prefers category scope (R7)
**Before:** `commonsAdapter.search()` runs the plain query ladder; the
`incategory:` signal appears only on the images-only structured rung in
`lookupEntityMedia` and as a plain-text parent rung.
**After:** when `topic.commonsCategory` is set, `search()` first issues one
`incategory:`-scoped **video** query (ladder[0] text + `incategory:`), before
the plain ladder runs. The ladder still runs as today (fallback when the
scoped query yields no gate-passing videos). The scoped query consumes one
rung of the adapter budget.

## Implementation Steps

1. RED: `tests/commonsRelevancy.test.ts` — R5a: video fixture at coverage
   0.40 rejected / 0.55 accepted; image fixture at 0.40 still accepted;
   trusted fixture exempt at 0.40 → verify:
   `DATA_DIR=/tmp/riffle-e11s02 node --import tsx --test tests/commonsRelevancy.test.ts`
2. GREEN: `COMMONS_VIDEO_COVERAGE_GATE = 0.5` constant; `pageToCandidate`
   video branch uses it → verify: step-1 command
3. RED: R5b — `nameCoverage` returns `matchedDisamb`; video "Pizzagate
   conspiracy theory (film)" rejects a candidate titled only "conspiracy
   theory"; trusted P10 with zero disambig matches stays exempt → verify:
   step-1 command
4. GREEN: `pageToCandidate` rejects non-trusted videos with
   `matchedDisamb === 0` when `topic.disambiguator` exists → verify:
   step-1 command
5. RED: R6 — P10 video fixture with unknown dimensions rejected; below
   640×360 rejected; 1280×720 accepted; `features.relevance` NOT forced to 1
   for videos (P18 image still forced); R1 duration rejection on a P10 video
   pinned through `passHardGates` → verify: step-1 command
6. GREEN: `lookupEntityMedia` part 1 — P10 video candidates filtered by
   known-dims + `meetsKindFloor('video', …)`; forced relevance restricted to
   P18 images → verify: step-1 command
7. RED: R7 — with `commonsCategory` set, the FIRST video query issued by
   `search()` carries `incategory:`; without it, query sequence unchanged;
   when the scoped query yields nothing, the ladder still runs (query-sequence
   assertions on a stubbed `fetchJson`) → verify: step-1 command
8. GREEN: `commonsAdapter.search` scoped-video pre-rung (one budget rung,
   `.catch(() => [])`, falls through to the plain ladder) → verify:
   step-1 command
9. Regression + evidence + Preflight: full suite; `npm run media:funnel`
   before/after note quantifying the relevancy tightening on the candidate
   funnel into `specs/verifications/e11s02-relevancy-evidence.md` → verify:
   `npm run typecheck && npm run lint && npm test`

## Verification Script (manual)

1. `npm run dev`; resolve a disambiguated topic (e.g. "Pizzagate conspiracy
   theory (conspiracy myth)") whose Commons footage is generic → resolution
   trace shows the off-disambig video rejected at the name gate.
2. A topic with a Wikidata P10 pointing at a low-res or dimension-less video
   serves its P18 image (or the best computed video) instead of the raw P10.
3. A topic whose entity has `commonsCategory` shows the `incategory:` video
   query first in the resolution trace (`logs/media_resolution.jsonl`).

## Out of scope

- Non-Commons 0.34 gates (`loc.ts`, `museums.ts`, `openverse.ts`,
  `optional.ts`, `smithsonian.ts`) — policy scopes R5 to Commons video.
- `meetsKindFloor` unknown-dims fail-open for images and non-P10 videos —
  R6 withdraws it for P10 videos only.
- R8–R11 (YouTube heuristics + Gemini judge) — story e11s03.
- The unregistered `wikimediaCommons.ts` ladder module (its `incategory`
  usage is dead code, same class as `internetArchive.ts` noted in e11s01).
- `lookupEntityMedia` part 2 (structured depicts/category rung) — already
  uses `incategory:` for images; R7 does not touch it.

## Risks

- **Hit-rate dip:** 0.5 gate + disambig requirement will reject some
  previously-served Commons videos. Mitigation: task 9 quantifies via funnel;
  images untouched so the fallback ladder still fills slots.
- **R6 false rejects:** a legitimately relevant P10 with missing imageinfo
  dimensions is now rejected. Mitigation: Commons `imageinfo` almost always
  carries width/height; the resolution trace names the reject.
- **R7 budget pressure:** the pre-rung consumes one of `rungsLeft`. With the
  default budget (3) the ladder still gets 2 rungs; pinned by test.