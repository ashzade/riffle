# Story e11s03 — YouTube quality heuristics + Gemini video judge (R8–R10)

**Epic:** e11-media-video-policy · **Spec:** `specs/tech-architecture/media-video-policy.md` §3C (R8–R10), §4, §5
**Type:** feat (sourcing quality) · **Risk:** P1 (external integration, no interface changes) · **BCPs:** 4
**Critic pass:** read-only architect-critic audit via scout (agent_team CLI unavailable in this
environment — critique run in-parent per AGENTS.md fallback, same pattern as e11s02); verdict
recorded in the ledger commit message.

## Context

e11s01 made every video carry a real duration or die; e11s02 tightened Commons. The remaining
bleed is YouTube *quality*: the hunt path accepts whatever clears relevance + duration, so
low-view clickbait, non-English audio, AI-slop compilations, and content-farm channels reach
the feed. Three gaps:

1. **Dead knobs and missing cheap gates** (`server/mediaSources/youtube.ts`): `minViews` is read
   into config (`youtube.ts:279`) and never compared against `statistics.viewCount`;
   `defaultAudioLanguage` is never checked; there are no AI-slop/clickbait title regexes; a
   farm whose templated titles occupy half the result set is not detected.
2. **No channel identity check**: `videos.list` is called with
   `part=contentDetails,statistics,snippet` (`youtube.ts:303`) — `topicDetails` is the same
   units but unused, and the uploader is never looked up, so a 47-subscriber farm channel is
   indistinguishable from an educator channel.
3. **No semantic judgment**: the only curation LLM (`server/aiCurator.ts`) curates text facts;
   nothing ever judges video candidates, even though the hunt path is already selective
   (budget slots, priority floor, `youtubeSpendAllowed`).

**Decisions pinned at planning (2026-12-10, Gate-2 plan APPROVED by user — all six):**

- **D1** — Channel-age floor: reject uploaders whose channel `publishedAt` is younger than
  **90 days** (`YOUTUBE_MIN_CHANNEL_AGE_DAYS`, default 90). A young channel with ≥1 000 subs
  is usually a renamed/purchased channel; the subscriber floor alone cannot see that.
- **D2** — Farm signal thresholds: the same `channelTitle` appears in **≥ 3** results of one
  search **and ≥ 2** of those titles share their first three words (case-insensitive) → reject
  that channel's results, reason `quality`. Below either threshold: keep (no rejection on
  weak evidence).
- **D3** — Judge drop rule: a candidate is dropped only when the verdict says
  `relevant === false` or `likelyAiGenerated === true`. `productionQuality` is recorded
  (candidate `_ytJudge` provenance) but is never a hard gate — keeping it decorative avoids a
  second, untestable quality dial.
- **D4** — `defaultAudioLanguage` absent → pass. The field is optional in YouTube search
  snippets; rejecting absent values would nuke most legitimate videos.
- **D5** — The judge shares `aiCurator`'s cooldown state: a Gemini 429 pauses text curation
  and the video judge together (same API key, same quota). Implemented by exporting a small
  `openAiCurationCooldown(ms)` from `aiCurator.ts`; the judge reads `isAiCurationInCooldown()`.
- **D6** — One judge call per adapter search, after the cc→embeddable fallback resolves and
  before the result cache is written (cache stores final, judged candidates).

## Zoom-out check (existing modules)

- **`server/mediaSources/youtube.ts`** — purpose: Tier-3 YouTube video sourcing with quota/
  budget shaping; only the resolver calls it on the selective hunt path. Callers:
  `mediaResolver.ts:604,828` via `runAdapter`. Contracts: `MediaCandidate[]` with `durationSec`
  populated (e11s01 invariant — untouched here); hard gates stay owned by `passHardGates`,
  adapter checks are pre-filters (R4). This story adds pre-filters only; no candidate shape
  change except additive provenance.
- **`server/aiCurator.ts`** — purpose: text-fact Gemini curation + grounding. Callers:
  `contentPool.ts` (text pipeline), tests. Contracts: `AiGenerateAdapter` (injectable),
  `isAiCurationEnabled()`, `isAiCurationInCooldown()`, retry/cooldown semantics. This story
  only *adds* an exported `openAiCurationCooldown(ms)` and imports nothing else outward —
  aiCurator never imports the judge (dependency direction: judge → aiCurator).
- **NEW `server/videoJudge.ts`** — purpose: Gemini video judge over YouTube hunt candidates.
  Callers: `youtube.ts` (production), `tests/youtubeQuality.test.ts` (injected adapter).
  Contracts: mirrors `curateArticleWithAi` — injectable `AiGenerateAdapter`, deterministic
  fallback on no-key/disabled/cooldown/invalid-JSON, never throws. **Reason for Depth:**
  the judge needs its own schema, prompt, and drop rule; inlining ~150 lines into
  `youtube.ts` (already 459 lines with quota machinery) would make the judge untestable
  without stubbing the whole adapter. A separate module is the minimal testable seam.

## Requirements (delta tags)

#### ADDED: YouTube cheap quality pre-gates (R8)
Before scoring in `youtubeAdapter.search`:
- `statistics.viewCount < cfg.minViews` → reject (reason `quality`). The existing
  `YOUTUBE_MIN_VIEWS` (default 10 000) knob becomes live.
- `defaultAudioLanguage` present on the search snippet and not `en` → reject (D4: absent passes).
- AI-slop/clickbait regexes over title+description → reject (reason `quality`): `#shorts` tag,
  majority-ALL-CAPS title (≥ 70% of letter-words uppercased, ≥ 4 words), `you won't believe`,
  `gone \w+`, link-farm descriptions (≥ 5 URLs), repeated emoji bursts (same emoji ≥ 4×).
- Farm signal per D2 → reject that channel's results (reason `quality`).

#### ADDED: Channel identity floor + topic overlap (R9)
- Add `topicDetails` to the existing `videos.list` parts (same quota units). When
  `topicDetails.topicCategories` is present, require ≥ 1 category slug token overlap with the
  topic's tokens/title; zero overlap → reject. Absent `topicCategories` → pass.
- One `channels.list` call per search (1 unit) for the top candidate's `channelId` **after**
  R8 survivors: `subscriberCount < YOUTUBE_MIN_SUBSCRIBERS` (default 1 000) **or** channel
  `publishedAt` younger than `YOUTUBE_MIN_CHANNEL_AGE_DAYS` (default 90, D1) → reject that
  channel's candidates. `channels.list` failure (quota/4xx/5xx) never rejects — it is skipped
  (same fail-open posture as the rest of the hunt). Hidden-subscriber-count channels
  (`subscriberCount` absent) pass the floor.

#### ADDED: Gemini video judge (R10)
New `server/videoJudge.ts`, `export async function judgeVideoCandidates(candidates, opts)`:
- Input: top-K (K = 5, D6) candidates by `_ytScore` desc — title, description, channel, stats.
- Schema: `{ verdicts: Array<{ index, relevant, productionQuality, likelyAiGenerated, rejectReason? }> }`.
- System instruction rejects: AI-generated/TTS content farms, slideshow/compilation videos,
  off-topic matches, clickbait-without-substance.
- Drop rule per D3. Verdicts for indices outside the judged window or missing → candidate kept.
- Fallback (keep all, log `fallbackReason`) when: `GEMINI_API_KEY` absent,
  `MEDIA_FLAG_VIDEO_JUDGE` explicitly `false` (default on-with-key), cooldown active (D5),
  invalid JSON, or any thrown error. Retries mirror aiCurator (`maxRetries` 2, backoff 1 200 ms,
  429 opens the shared cooldown). Never throws; never blocks beyond existing hunt timeout.
- Injectable `AiGenerateAdapter` for tests (same seam as `curateArticleWithAi`).

#### ADDED: Spec hygiene for touched files (R11 residue)
Every new/modified file in this story cites
`specs/tech-architecture/media-video-policy.md` (not the missing `docs/media*.md`). The
broader stale-citation cleanup outside this story's files stays out of scope (R11's e11s01
commit `dcb263b` scoped itself the same way).

## Implementation steps

1. RED — `tests/youtubeQuality.test.ts`: R8 (minViews boundary 9 999/10 000, audio-language
   en/non-en/absent read from the **videos.list** snippet per critic B2, one
   positive+negative fixture per slop regex, D2 farm reject + both
   below-threshold keeps) (ref: §3C R8, D2, D4) → verify:
   `DATA_DIR=/tmp/riffle-e11s03 node --import tsx --test tests/youtubeQuality.test.ts`
2. GREEN — R8 pre-gates in the `youtubeAdapter.search` candidate loop → verify:
   `DATA_DIR=/tmp/riffle-e11s03 node --import tsx --test tests/youtubeQuality.test.ts`
3. RED — R9: `topicDetails` zero-overlap reject / overlap keep / absent pass; `channels.list`
   issued exactly **once per adapter search** (the cc→embeddable fallback path must not
   double it), below-floor + too-young rejects, floors-fail-open
   on API error and hidden counts → verify: same test file.
4. GREEN — R9 (`topicDetails` part, overlap check, single `channels.list` via
   `enqueueYouTubeCall`, placed post-fallback) → verify: same test file.
5. RED — judge module: accept verdicts, D3 drop rule, out-of-window verdicts kept,
   invalid-JSON / cooldown / flag-off / no-key fallbacks keep-all, K ≤ 5 window, injected
   adapter, bounded retries → verify: same test file.
6. GREEN — `server/videoJudge.ts` + `openAiCurationCooldown` export in `aiCurator.ts` +
   judge call wired into `youtube.ts` post-fallback + **D6 cache-bypass for transient
   fallbacks, pinned by tests** → verify: same test file.
7. Evidence + regression: full Preflight; evidence doc
   `specs/verifications/e11s03-youtube-quality-evidence.md` (baseline: `YOUTUBE_MIN_VIEWS`
   dead-knob proof + judge fallback matrix; note that `search.list` costs 100 quota units per
   Google's docs — the repo's "2 units" is an internal budget abstraction, do not conflate);
   ledger/handoff updates → verify:
   `npm run typecheck && npm run lint && npm test`

## Verification Script (Step-by-Step)

1. `npm test` — `tests/youtubeQuality.test.ts` all green; no regression in
   `tests/mediaDurationCap.test.ts` (duration pins) or `tests/commonsRelevancy.test.ts`.
2. Without `GEMINI_API_KEY`: hunt still returns candidates (fallback keep-all) — pinned in tests.
3. `MEDIA_FLAG_VIDEO_JUDGE=false`: judge skipped, `fallbackReason` logged.
4. `specs/verifications/e11s03-youtube-quality-evidence.md` records the before/after.

## Out of scope

- Pixabay quality gates (R8 is YouTube-scoped per spec §3C).
- YouTube curated-JSON channel curation (`youtubeCurated.ts` — human-curated list, different
  trust model).
- Broader stale `docs/media*.md` citation cleanup outside this story's files.
- `productionQuality`-based scoring (D3 — recorded, not gated).
- Judge prompt tuning beyond the spec's four reject criteria.

## Risks

- **`YOUTUBE_MIN_VIEWS` flip is a hit-rate dip on long-tail topics** — deliberate per spec §3C
  (knob exists to be enforced); detectable via the funnel report's YouTube empty trend.
- **`defaultAudioLanguage` source corrected by critic B2** — the field is documented on the
  `videos.list` Snippet resource, and the gate reads it from `detail.snippet` only (the search
  snippet is not relied on). Pinned by a test fixture whose search snippet never carries the
  field; if Google ever drops it, D4's absent-pass makes the gate a no-op rather than a rejector.
- **`channels.list` hidden counts** (`subscriberCount` absent on hidden channels) — pass, not
  reject; pinned.
- **Judge quota spend** — bounded: one call per YouTube search, shared cooldown (D5), and the
  hunt path is already budget-slot gated; no new budget surface beyond the spec's note.
- **ALL-CAPS heuristic false positives** on all-caps proper nouns (e.g. "NASA APOLLO 11") —
  mitigated by the ≥ 4-word + 70% thresholds; negative fixtures pinned.