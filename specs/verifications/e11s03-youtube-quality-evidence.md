# e11s03 Evidence — YouTube Quality Heuristics + Gemini Video Judge

Story: `specs/epics/e11-media-video-policy/e11s03-youtube-quality.md` (R8–R11 residue)
Branch: `feat/e11s03-youtube-quality`
Policy: `specs/tech-architecture/media-video-policy.md` §3C

## Baseline proof: `YOUTUBE_MIN_VIEWS` was a dead knob

Before this story, `getYouTubeConfig()` read `YOUTUBE_MIN_VIEWS` (default 10 000) and the
value was **never compared anywhere** — repo-wide grep for `minViews` hit only the config
definition (`server/mediaSources/youtube.ts`). Videos with a handful of views were sourced
with full trust. The RED commit for task 1 pins the flip: `9999` rejects, `10000` passes.

## What changed (green commits)

| Req | Commit | Behavior |
|-----|--------|----------|
| R8 | `8c45a4c` (RED) / R8 green commit | `minViews` enforced; `defaultAudioLanguage` (videos.list snippet, absent passes per D4); slop regexes (`#shorts`, majority-ALL-CAPS ≥70% of ≥4 letter-words, `you won't believe`, `gone \w+`, ≥5-URL descriptions, same emoji ×4); D2 farm signal (channel in ≥3 raw results + shared 3-word prefix in ≥2 → reject channel) |
| R9 | `f433085` | `topicDetails` added to the existing videos.list parts (zero extra quota units); present-but-zero-overlap categories reject, absent passes; ONE `channels.list` call per adapter search for the top candidate's channel — subscriber floor (`YOUTUBE_MIN_SUBSCRIBERS`, 1 000) and 90-day age floor (`YOUTUBE_MIN_CHANNEL_AGE_DAYS`, D1); every failure mode fails open (quota/4xx/5xx, missing item, hidden counts) |
| R10 | `fb6b28f` | New `server/videoJudge.ts` mirroring aiCurator contracts (injectable `AiGenerateAdapter`, bounded retries 2×/1 200 ms backoff, never throws); D3 drop rule = `relevant === false` ∨ `likelyAiGenerated === true`, `productionQuality` recorded but never gated; K=5 window post-fallback (D6); D5 shared cooldown via new `openAiCurationCooldown` export |
| B1 (critic) | `fb6b28f` | D6 cache hygiene: transient empties (network/quota/5xx — not true empties) are no longer written to the result cache; a transient miss can't poison the 2 h miss TTL |

## Judge fallback matrix (pinned in `tests/youtubeQuality.test.ts`)

| Condition | `fallbackReason` | Adapter called? | Candidates |
|-----------|------------------|-----------------|------------|
| No `GEMINI_API_KEY` | `no_key` | no | kept (verification §2) |
| `MEDIA_FLAG_VIDEO_JUDGE=false`/`0` | `flag_off` | no | kept |
| aiCurator cooldown active (D5) | `cooldown` | no | kept |
| Client build failure | `no_client` | no | kept |
| 429 / quota | `quota` (opens **shared** cooldown) | yes (1) | kept |
| 5xx/transport ×(1+retries) | `error:…` | yes (≤3) | kept |
| Invalid JSON | `invalid_json` | yes (≤3) | kept |
| Verdict `relevant=false` | — | yes | dropped |
| Verdict `likelyAiGenerated=true` | — | yes | dropped |
| Missing / out-of-window verdict | — | yes | kept |

## Quota accounting note (do not conflate)

Per Google's docs, `search.list` costs **100 quota units** per call; `videos.list`,
`channels.list`, and `videos.list` part additions cost 1. The repo's "2 units per search"
comment is an **internal budget abstraction** (slot counting in `youtubeQuota.ts`), not the
Google quota figure. This story adds **zero** new search.list calls; the one new
`channels.list` call costs 1 Google unit per adapter search and is inside the existing slot
budget.

## Regression surface

- `tests/mediaDurationCap.test.ts` (R1 duration pins) and `tests/commonsRelevancy.test.ts`
  untouched and green in the full `npm test` run.
- Full Preflight on the green commit: **typecheck OK · lint 0 errors (51 pre-existing warnings)
  · `npm test` 806 tests — 802 pass, 0 fail, 4 skipped** (`tally guard: tests=806 pass=802
  fail=0`).
- Lint: no new warnings (the single `youtube.ts` warning is pre-existing
  (`ytBudgetExhaustedLoggedOn`) and untouched by this story).

## Verification (story §Verification)

1. `npm test` — `tests/youtubeQuality.test.ts` 27/27 green; no regressions.
2. No-key hunt returns candidates — pinned (`wiring: no GEMINI_API_KEY…`).
3. `MEDIA_FLAG_VIDEO_JUDGE=false` — judge skipped with `flag_off` — pinned.
4. This document records the before/after.