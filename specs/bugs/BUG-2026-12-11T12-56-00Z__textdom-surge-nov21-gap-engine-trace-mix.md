# BUG-2026-12-11T12-56-00Z — text_dominant "surge" on Nov 21: the gap engine's low-yield searches took over the resolution trace log; the resolver verdict itself did not regress

**Date:** 2026-12-11
**Severity:** medium
**Priority:** P2
**Scope:** `server/mediaGaps.ts` (gap engine, demand hook), `server/mediaResolver.ts` (`searchMediaCandidates` + `resolveMediaForCard`, shared trace log), `server.ts` (15-min gap tick, `noteServedCardsForMedia`), `data/mediaGapQueue.json`, `logs/media_resolution.jsonl`
**Status:** closed — accepted per owner ruling 2026-12-12 (board t_52863580, comment #78: ACCEPT); root cause identified 2026-12-11 on branch `investigate/textdom-surge-nov21` (investigation only; no code changed). Rationale: logging-mix artifact — the resolver verdict did not regress; the real re-queue churn is bounded by the landed retry cap and trace lines carry caller/pid tags (78381c3); fills>0 demonstrated post-deploy 2026-12-13 (32b6c9a).
**Story:** fix

## Symptom (as reported by the sibling investigation)

The share of card resolutions ending `text_dominant` in `logs/media_resolution.jsonl`
surged from 7–14% (Nov 16–20) to 54–85% starting **2026-11-21**, the day `85a5e2a`
"fixing media engine" hit main. Stated consequences: text-dominant cards never clear
the media gap → unbounded re-queue loops (one title re-resolved 135×/day) → the content
pool's video supply dried up.

The surge numbers are **confirmed**:

| Day | total | video % | image % | text_dominant % |
|-----|------:|--------:|--------:|----------------:|
| Nov 16 | 796 | 29% | 63% | 7% |
| Nov 17 | 302 | 53% | 45% | 0% |
| Nov 18 | 385 | 35% | 58% | 5% |
| Nov 19 | 316 | 38% | 53% | 7% |
| Nov 20 | 115 | 33% | 53% | 13% |
| **Nov 21** | **807** | 14% | 29% | **56%** |
| Nov 24 | 572 | 20% | 53% | 26% |
| Nov 26 | 872 | 9% | 16% | 74% |
| Nov 29 | 1018 | 3% | 12% | 84% |
| Dec 2 | 1172 | 5% | 9% | 85% |

## Evidence

### 1. Two different callers write the same trace log — and only one of them is new on Nov 21

`media_resolution.jsonl` receives lines from **two** code paths in `server/mediaResolver.ts`:

- `resolveMediaForCard()` (hook / interactive resolution). Its `text_dominant` outcome
  always passes through the step-8 "one last chance" commons fallback, so **every
  resolver text_dominant trace contains ≥2 `commons` steps**.
- `searchMediaCandidates()` (line 761) — the ranked candidate list used by the gap
  engine's fact/chapter fills. It appends to the **same** log
  (`appendResolutionTraceLog`, line 854) but runs a single fan-out with no yt/px
  spend steps and no second commons pass, so its `text_dominant` traces contain
  **exactly 1 `commons` step**.

`searchMediaCandidates` was introduced by **`85a5e2a` (Nov 21, "fixing media engine")** —
`git log -S searchMediaCandidates` returns exactly that commit. Classifying every
`text_dominant` trace by step signature:

| Day | resolver-style (≥2 commons) | gap-search-style (1 commons) |
|-----|---------------------------:|-----------------------------:|
| Nov 16–20 | 56, 3, 21, 25, 16 | **0, 0, 0, 0, 0** |
| Nov 21 | 41 | **412** |
| Nov 25 | 4 | 414 |
| Nov 29 | 3 | 857 |
| Dec 2 | 2 | 997 |

Before Nov 21 **every** text_dominant line was a real card resolution. From Nov 21 on,
**90%+ of text_dominant lines are gap-engine candidate searches**, and the gap searches'
own text_dominant rate is 55% → 88–96% by Nov 26–Dec 2. The headline metric's
composition changed, not (primarily) the verdicts.

### 2. The card resolver's own text_dominant rate did not regress on Nov 21

Restricting to resolver-style traces (youtube/pixabay step present), the text_dominant
rate is: Nov 16 22%, Nov 19 14%, Nov 20 24% → Nov 22 **8%**, Nov 24 **5%**, Nov 25 **2%**,
Nov 26 **0%** … Dec 2 **1%**. (Dec 3–9 shows 15–69% again on small samples of 33–675/day —
the same churn-window anomaly the sibling ticket flags for Dec 3–4; worth a follow-up but
not the Nov 21 event.) The resolver got *better* at finding media after Nov 21; the log
just became dominated by a different, structurally lower-yield caller.

### 3. Gap searches are low-yield by construction — they retry slots that already failed

`fillTopic()` (`server/mediaGaps.ts`) calls `searchMediaCandidates` **without
`includeExpensive`**, so gap passes never query YouTube/Pixabay, and with
`excludeKeys` = every media key already in the deck. Gap searches therefore re-query
topics whose slides already came up empty once, against a shrinking candidate pool, and
end `text_dominant` most of the time. Each failure calls `markAttempt()` → the slot stays
queued on a 12h cooldown → the 15-minute gap tick (`server.ts`, `MEDIA_GAP_INTERVAL_MIN=15`)
re-resolves it → another text_dominant trace line. The demand hook
`noteServedCardsForMedia()` (server.ts:1141, also new in `85a5e2a`) re-queues every empty
slot of every served deck, feeding the same loop from reader traffic.

### 4. The re-queue loop is real, but the 4-attempt cap never engages — attempts are lost

`MAX_SLOT_ATTEMPTS = 4` with a 30-day terminal re-check exists
(`server/mediaGaps.ts:69`), yet `data/mediaGapQueue.json` (255 queued slots) shows an
attempts distribution of **{0: 216, 1: 39}** — nothing above 1, across weeks of
re-queuing. Per-title re-resolution in the log reaches 33–57×/day (Nov 25–29) and 135×/day
(Voynich, Dec 3 — though that day's 135 were 129 gap-search *image hits* + 1 text_dominant,
i.e. churn on a hot topic during the sibling ticket's Dec 3–4 anomaly window, not pure
failure retry). Attempt history is evidently being lost — most plausibly because several
dev servers share this `data/` directory (sibling ticket: 6–8 concurrent instances): each
process holds its own in-memory queue, persists last-writer-wins to
`data/mediaGapQueue.json`, and never sees another instance's `markAttempt`, so cooldowns
and the attempt cap never accumulate. The loop is bounded per process but unbounded across
the shared-data fleet.

### 5. Demand mix shifted to image-poor content at the same time (secondary, real)

Category mix of resolution traces, Nov 16–20 vs Nov 21 onward:

- Before: SCIENTIFIC PHENOMENON, Notable Historical Figures, Historical Economics,
  CULTURAL LORE — well-illustrated evergreen topics.
- After: **Wikipedia DYK (6,337 lines, 39% of all post-Nov-20 traces)**, HISTORICAL_MYSTERY,
  Category:Fringe science, Category:Unexplained phenomena — the v2 sourcing pipeline's
 DYK/"mystery" feed (Nov 17–20 commits "adding more topic sources", chapters v2).

DYK and mystery articles are structurally media-poor, so even honest resolver verdicts on
this mix trend higher. This shifts the baseline but cannot produce the step change — the
step change aligns exactly with the gap engine's first day.

### 6. Video supply

Gap searches never call YouTube/Pixabay (`includeExpensive` unset), so gap traffic
contributes **zero** video to the trace log or the pool; its video share collapsed from
40–49% (pre-Nov-21 "no-spend-step" traces) to 0–7% (Nov 26 onward). `data/contentPool.json`
video entries by creation day: 18 on Nov 24, then a trickle of 1–7/day. The pool's video
inflow depends on resolutions that end in video; as the log fills with low-yield gap
searches over DYK topics, pool video supply thins. The YouTube-specific gate bugs are
already ticketed and fixed Dec 10 (sibling ticket §Consequences: `e462a3f`, `a36dd7f`,
`4d66df7`) and are not re-investigated here.

## Suspect verdicts

1. **`85a5e2a` (Nov 21 "fixing media engine") — CONFIRMED as the trigger, via mechanism
   (a)+(b), not via verdict tightening.** It introduced `server/mediaGaps.ts`,
   `searchMediaCandidates()` writing to the same trace log, the 15-min gap tick, and the
   demand re-queue hook. It did **not** tighten the resolver verdict: the only scoring
   change is `mediaGoodEnough()` moving from a local `0.55` default to
   `mediaConfig.getMediaGoodEnoughThreshold()` (default `0.62`) — which only decides
   whether the expensive hunt is skipped, and the resolver's text_dominant rate fell after
   the change, not rose. Same-day `e962498` only adds `normalizeMediaSlots` around
   `finish`/`cacheAndReturn` — no verdict impact.
   - Note: the task brief attributed the message "fix(media): intro cards draw from the
     same article media pool as facts" to `85a5e2a`; that message is actually `8f7f067`
     (**Nov 25**). The Nov 25 commit post-dates the surge and did not change the trend
     (Nov 25 54% → Nov 26 74% is explained by gap-search volume + DYK mix, per §1/§5).
2. **`b1ee1cf` / `c667078` (Nov 22 cleanup) — REFUTED.** Repo hygiene only (Dockerfile,
   render.yaml, package-lock, python pipeline packaging). text_dominant was already 57%
   on Nov 22 morning, before these landed at 12:02/12:55 local.
3. **`9ecdbbe` (Nov 19 "add content to pool") — REFUTED.** Data-only (contentPool.json,
   feedDecisions.json, 45 log lines, images). No media code touched; text_dominant was 7%
   on Nov 19.
4. **External event / adapter supply shift — REFUTED as primary.** Commons/Wikipedia hit
   rates and tier mix are stable across the boundary; the change is in which caller logs
   and what it queries, not in what the adapters return.

## Root cause

`85a5e2a` added a second, structurally low-yield resolution caller — the media-gap
engine's `searchMediaCandidates` — that writes to the same `media_resolution.jsonl`
trace log as the real card resolver, with no caller/field distinguishing them. Gap
searches retry already-empty slots, exclude the deck's used media, and skip video
adapters, so they end `text_dominant` 55–96% of the time; the 15-min tick plus the
demand re-queue hook turn each failure into more searches, and shared-`data/` dev
instances lose attempt history so the 4-attempt cap never engages. The result is that
~90% of "resolutions" in the log after Nov 21 are gap-retry churn over an increasingly
DYK-dominated, media-poor topic mix — reading as a resolver regression and a video
supply collapse when it is mostly a **measurement-composition change plus an unbounded
retry loop**.

## Recommendations (not implemented — investigation-only ticket)

1. **Tag trace lines by caller** (`caller: 'resolver' | 'gap-search' | 'chapter-enrichment'`
   and/or pid+runId per the sibling ticket's rec 2) so text_dominant% is computed per
   caller. Today's dashboard metric is meaningless as a resolver-health signal.
2. **Bound the retry loop for real**: persist attempt history so it survives restarts and
   is not clobbered by concurrent instances sharing `data/` (single-writer or per-pid
   queue files); honor `MAX_SLOT_ATTEMPTS` → terminal re-check as designed.
3. **Back off gap retries on consecutive text_dominant outcomes** for the same slot
   (exponential, not fixed 12h) — a slot that has failed N times against the same
   candidate pool will fail again.
4. **Deprioritize or exclude DYK/mystery categories from gap sweeps** until the resolver's
   baseline on that mix is measured; they dominate queue volume and inflate churn.
5. Re-baseline the "media coverage" dashboard on **unique titles/day with media found**
   (pairs with sibling ticket rec 4) rather than raw resolution outcomes.
6. Follow up on the Dec 3–9 resolver-style text_dominant elevation (15–69% on small
   samples) separately — it post-dates this event and overlaps the sibling ticket's
   Dec 3–4 churn anomaly.

## Out of scope

- YouTube/Pixabay adapter gate bugs (ticketed/fixed Dec 10: BUG-2026-12-10T16-35,
  -17-05, -19-30).
- The Dec 5 ingest-volume collapse (sibling ticket
  BUG-2026-12-11T04-22-00Z__daily-ingest-volume-collapse-dec-5.md).
- Render production metrics (local logs only).

## Post-deploy evidence (2026-12-13) — card t_6c8f3c13

**Instance measured:** prod `https://smartscroll-1rej.onrender.com` (the running instance; no local dev instance was running).

**Build-recency caveat:** the deployed SHA is not exposed (`GIT_SHA` commented out in `render.yaml`), so recency is behavioral, not SHA-provable: Render `autoDeploy: true`; all four fill-engine repair commits are ancestors of `origin/main` >24 h before the probe (`e462a3f` 12-10; `78381c3`, `5ff33df`, `7a7ab09` 12-11); the gap loop was observed passing with `errored=0`.

**Measurements** (method — repeatable: `GET /api/feed/health` unauthenticated; `GET /api/media/gaps` with `Authorization: Bearer $ADMIN_API_KEY` loaded at runtime from `.env`, never echoed):

| Probe (UTC) | queued | demandQueued | filled | empty | errored | last pass |
|---|---|---|---|---|---|---|
| 2026-12-13 00:52–00:54 (card t_df2abea7) | 46 | 10 | 2 | 42 | 0 | 00:34:11Z — filledSlots=2 of attempted=8, topics=3, demand=8, 4469 ms |
| 2026-12-13 01:02:50 (card t_6c8f3c13) | 36 | 0 | 0 | 36 | 0 | 01:01:42Z — filledSlots=0, topics=12, sweep=36, 8670 ms |

**fills > 0 is demonstrated post-deploy:** the 2026-12-13T00:34:11Z pass filled **2 of 8 attempted slots** — the repaired engine still fills when candidates exist, so the trace-mix composition change (not a resolver regression, per §2) remains the correct reading of the text_dominant share. Servable content: `activeTopics=623` (614 at audit, +9), `totalTopics=1247`.

**What this ticket predicted, observed:** the 01:01:42Z pass swept 36 archive slots and filled 0 with `errored=0` — gap searches over the media-poor DYK-mix archive remaining low-yield, exactly as §3 describes. The difference from Nov 21–Dec 2 is that the loop is now bounded (`5ff33df` bounded retries + dead adapters disabled) and observable (`78381c3` caller/pid trace tags — verified at code level; Render-side trace logs are not externally inspectable, so prod log composition could not be re-checked from here).

**Counter caveat:** the filled 2→0 movement between the two probes is an in-memory-stats reset on process restart (`server/mediaGaps.ts:113-122, 828-829`; the queue itself persists/restores at `:1178+`, and filled media persists through the media store) — not lost fills. No new failure observed; no bug ticket filed.

**Owner ruling:** ACCEPT recorded on board t_52863580 (comment #78, 2026-12-12). Ticket-status closure recorded 2026-12-13 (card t_52863580) — the Status header above now reads closed/accepted.