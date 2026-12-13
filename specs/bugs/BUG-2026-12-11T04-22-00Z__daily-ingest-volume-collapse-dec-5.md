# BUG-2026-12-11T04-22-00Z — Daily ingest volume collapsed ~4× on Dec 5: concurrent instance count dropped, not a pipeline regression

**Date:** 2026-12-11
**Severity:** medium
**Priority:** P2
**Scope:** `server.ts` (6h sourcing / upgrade / pre-narrated timers, 15-min media-gap tick), `server/sourcing/pipeline.ts`, `server/mediaGaps.ts`, `logs/sourcing_rejections.jsonl`, `logs/media_resolution.jsonl`, `data/reviewQueue.json`
**Status:** closed — accepted per owner ruling 2026-12-12 (board t_52863580, comment #78: ACCEPT); root cause identified 2026-12-11 on branch `investigate/ingest-volume-collapse` (investigation only; no code changed). Rationale: environmental cause (concurrent instance count dropped, not a code regression); churn amplifiers already removed by the landed retry cap + dead-adapter fixes; volume stays under watch via the post-deploy evidence (fills>0 demonstrated 2026-12-13, 32b6c9a).
**Story:** fix

## Symptom

Daily card-resolution volume (local `logs/media_resolution.jsonl`, `logs/media_resolution.jsonl` lines/day)
collapsed starting **Dec 5**: 213, 356, 498, 498, 525 vs 737, 1172, 2917, 2205 on Dec 1–4.
Stated consequence: the content pool stopped receiving new YouTube/video entries (22 YT entries in
`data/contentPool.json` are mostly older than Nov 24).

## Evidence

### Daily table (computed from the two JSONL logs; bursts = events separated by >20 min)

| Day | Media res | Bursts | Uniq titles | Repeat× | text_dom % | Sourcing rej | Bursts | Rej/burst |
|-----|----------:|-------:|------------:|--------:|-----------:|-------------:|-------:|----------:|
| Nov 25 | 768 | 28 | 196 | 3.9 | 54% | 4012 | 25 | 160 |
| Nov 26 | 872 | 26 | 137 | 6.4 | 74% | 5936 | 28 | 212 |
| Nov 27 | 686 | 31 | 141 | 4.9 | 77% | 5280 | 28 | 189 |
| Nov 28 | 870 | 29 | 147 | 5.9 | 72% | 5991 | 30 | 200 |
| Nov 29 | 1018 | 32 | 130 | 7.8 | 84% | 6929 | 32 | 217 |
| Nov 30 | 1029 | 31 | 132 | 7.8 | 84% | 6833 | 29 | 236 |
| Dec 1 | 737 | 22 | 104 | 7.1 | 82% | 4412 | 19 | 232 |
| Dec 2 | 1172 | 29 | 144 | 8.1 | 85% | 5659 | 22 | 257 |
| Dec 3 | 2917 | 16 | **483** | 6.0 | 75% | 7900 | 21 | 376 |
| Dec 4 | 2205 | 17 | 162 | **13.6** | 85% | 8935 | 24 | 372 |
| **Dec 5** | **213** | 10 | 76 | 2.8 | 85% | **469** | **3** | 156 |
| Dec 6 | 356 | 8 | 51 | 7.0 | 83% | 1055 | 6 | 176 |
| Dec 7 | 498 | 19 | 111 | 4.5 | 76% | 2196 | 9 | 244 |
| Dec 8 | 498 | 23 | 71 | 7.0 | 82% | 2595 | 12 | 216 |
| Dec 9 | 525 | 15 | 96 | 5.5 | 84% | 1775 | 7 | 254 |

(`sourcing_rejections.jsonl` starts Nov 24 — the sourcing pipeline log itself is only ~2 weeks old;
there is no pre-Nov-24 sourcing baseline.)

### 1. Run frequency collapsed; per-run yield did not

- Sourcing bursts/day: **19–24** (Nov 25–Dec 4) → **3–12** (Dec 5–9).
- Rejections **per burst**: 160–376 before vs 156–254 after — overlapping ranges. A change in fetch
  candidates, targets, slot caps, or filters would move per-burst yield; it cannot move run count.
- Rejection reason mix is unchanged (length-dominant throughout); eligibility rejections stay a
  stable ~0.5–1% of the day's total (Dec 4: 44/8935; Dec 8: 17/2595; Dec 9: 17/1775).

### 2. Burst chains decompose into per-process 6h timers → instance count is the driver

`server.ts` arms `sourcingTimer` at `SOURCING_REFRESH_HOURS ?? 6` (not set in `.env`), so **one
long-lived process = one burst chain firing 4×/day at a phase equal to its boot time**.

- Nov 25: 25 bursts ≈ **7 chains** at stable minute offsets (:05, :30, :1:29, :2:12, :4:14, :4:39,
  :5:21), each repeating at exact 6h spacing across consecutive days (00:05 → 06:05 → 12:05 → 18:05 …).
- Dec 4: 24 bursts ≈ **8 chains** (:15, :12, :48, :29, :03, :14, :54, :45); last fire **18:15 Friday**.
- Dec 5 (Saturday): **3 bursts = 1 chain** (:50). Dec 6–9: **2–3 chains** (:20, :59, :31).
- The machine did **not** reboot in the window (`last reboot`: only Dec 10 07:30; wtmp begins Nov 22),
  and there is **no crontab and no launchd job** — the process-count change was operational (servers
  stopped over the weekend / at the end of the e07–e08 sprint), not systemic.
- Caveat: log lines carry no pid/runId, so chains are inferred from periodicity, not directly
  attributed. See recommendation 2.

### 3. No config/code/deploy change around Dec 4–5

- `data/sourcingConfig.json` mtime **Nov 19 10:36** — untouched across the collapse.
- Zero commits to `origin/main` Dec 2–8 touching `server/sourcing/`, `server/mediaResolver.ts`,
  `server/mediaGaps.ts`, or `server/contentPool.ts` (the only nearby ones — Dec 8 `e206be6` hook-media
  via shared resolver, Dec 9 `a377b73`/`8636049` e11 gates — all post-date the collapse).
- Dec 4–6 commits are a11y / release tooling / provenance stamps only.
- These are **local** logs: `server/paths.ts` resolves `LOG_DIR` to the repo's `logs/` locally, while
  Render writes to its own mounted disk. A Render deploy cannot change local log volume.

### 4. No Gemini / eligibility-gate signature

- `server/sourcing/` has **zero** Gemini/genai imports; `server/eligibility.ts` is a local lexical
  gate with no network calls. (`src/services/eligibilityService.ts` is client-side and not imported
  by the server.) A Gemini/safety outage therefore cannot fail the sourcing gate closed.
- `data/sourceOutcomes.json` (7-day window ending Dec 9): `quota: 0`, ~0 timeouts on every source.
- `loc` (1869/1869) and `europeana` (1243/1243) show chronic **100% error rates** — but those errors
  scale with volume back to Nov 16 (Nov 16: loc 173, europeana 103), so they are adapter rot, not a
  Dec 5 trigger.

### 5. The headline "5–8×" overstates the real drop — the baseline was churn-inflated

- **Dec 3–4 is a 2-day anomaly**: 2917/2205 resolutions at repeat multipliers 6.0×/13.6× — the same
  title re-resolved up to **135×/day** (Voynich Manuscript, Dec 3) — with unique titles spiking to 483.
- Unique titles/day: 104–162 steady-state before → 51–111 after. Steady-state totals fell ≈ **2.2×**
  (Dec 1–2 avg ~950 → Dec 5–9 avg ~420), consistent with instance count 5–6 → 2–3.
- The repeat multiplier itself fell 6–13.6× → 2.8–7×: duplicate re-resolution of the same slots
  (demand-driven gap re-queue after text_dominant outcomes, per-process gap passes) scales with
  instance count. Pre-collapse "volume" was substantially duplicate work, not distinct content.

## Root cause

Daily volume = (concurrent server instances) × (runs per instance per day) × (yield per run).
**Only the first factor changed.** ~6–8 dev servers ran concurrently against this shared `data/` +
`logs/` until Friday Dec 4 ~18:15; 1–3 remained after (weekend + end of sprint). Per-run yield,
filters, config, quotas, and gates were unchanged. This is an operational artifact, not a code
regression — and the apparent 5–8× magnitude is inflated by (a) duplicate-resolution churn that only
happens when many instances share the queue and (b) the unexplained Dec 3–4 spike.

## Consequences — real product signals (distinct from the Dec 5 artifact)

- **text_dominant jumped 7–14% (Nov 16–20) → 54–85% from Nov 21 onward** — the day of `85a5e2a`
  "fixing media engine", which introduced `server/mediaGaps.ts`. Most ingest resolutions now find no
  media, so the pool receives few new video/image entries **regardless of throughput**. This predates
  the Dec 5 collapse and needs its own investigation (resolver tightened vs. supply shifted to
  image-poor DYK cards — Dec 2–9 resolutions are 44–97% "Wikipedia DYK").
- **Review-queue backlog**: 780 items pending in `data/reviewQueue.json` (all `simple-wiki`, none
  reviewed; mtime Dec 9). No cap exists in `enqueueItems` (dedupe only), so this is a backlog, not a
  block — but sourcing→pool supply is severed at the human gate.
- **YouTube-specific drought is already ticketed/fixed (Dec 10)**: lexical `topic_categories` gate
  (BUG-2026-12-10T16-35 → `e462a3f`), cc filter never applied (`a36dd7f`, BUG-2026-12-10T17-05),
  adapter gate rejections unsurfaced (BUG-2026-12-10T19-30 → `4d66df7`). The Dec 9 e11 gates post-date
  the Dec 5 collapse and are not its cause.
- **Adapter rot**: `loc` and `europeana` error on 100% of resolutions; `smithsonian` hit rate 0.4%
  (7657/7693 empty); `archive` 0 hits in 2373 resolutions — each still costs ~1–2 s per resolution.

## Recommendations (not implemented — investigation-only ticket)

1. Run **one canonical pipeline instance** (the Render production with its persistent disk) instead of
   N dev servers; dev servers must not share a production `data/` directory.
2. Add `pid` + `runId` to every line of `sourcing_rejections.jsonl` and `media_resolution.jsonl` so
   instance attribution never again requires chain decomposition.
3. Bound the text_dominant retry loop: a slot re-queued after K text_dominant outcomes should back off
   or stop (observed: same title re-resolved 135×/day; ~85% of all resolutions end text_dominant).
4. Report **unique-titles/day** next to raw totals in any volume dashboard — raw totals are
   churn-inflated and were the source of the alarming "5–8×" framing.
5. Triage the 780-item review queue (or auto-approve low-risk sources) to restore sourcing→pool flow.
6. Investigate or disable the dead adapters (`loc`, `europeana`, `smithsonian`, `archive` tier).

## Out of scope

- Dec 9 e11 video gates (post-date the collapse; separately ticketed and fixed Dec 10).
- Render production volume (not assessable from local logs; Render writes to its own mounted disk).
- The Nov 21 text_dominant surge (flagged above as its own investigation).

## Post-deploy evidence (2026-12-13) — card t_6c8f3c13

**Instance measured:** prod `https://smartscroll-1rej.onrender.com` (the running instance; no local dev instance was running). This ticket's local-log analysis is unchanged — Render-side volume is not assessable from local logs (Out of scope, above).

**Build-recency caveat:** the deployed SHA is not exposed (`GIT_SHA` commented out in `render.yaml`), so recency is behavioral, not SHA-provable: Render `autoDeploy: true`; all four fill-engine repair commits are ancestors of `origin/main` >24 h before the probe (`e462a3f` 12-10; `78381c3`, `5ff33df`, `7a7ab09` 12-11); the gap loop was observed passing with `errored=0`.

**Measurements** (method — repeatable: `GET /api/feed/health` unauthenticated; `GET /api/media/gaps` with `Authorization: Bearer $ADMIN_API_KEY` loaded at runtime from `.env`, never echoed):

| Probe (UTC) | queued | demandQueued | filled | empty | errored | last pass |
|---|---|---|---|---|---|---|
| 2026-12-13 00:52–00:54 (card t_df2abea7) | 46 | 10 | 2 | 42 | 0 | 00:34:11Z — filledSlots=2 of attempted=8, topics=3, demand=8, 4469 ms |
| 2026-12-13 01:02:50 (card t_6c8f3c13) | 36 | 0 | 0 | 36 | 0 | 01:01:42Z — filledSlots=0, topics=12, sweep=36, 8670 ms |

**fills > 0 is demonstrated post-deploy:** the 2026-12-13T00:34:11Z pass filled **2 of 8 attempted slots**. Servable content: `activeTopics=623` (614 at the 2026-12-11 audit, +9), `totalTopics=1247`, 62.3% of the ~1,000 target.

**The filled 2→0 movement between probes is a counter artifact, not lost fills:** gap stats are in-memory only and reset on process restart (`server/mediaGaps.ts:113-122`; cumulative increments at `:828-829`), while the queue itself persists/restores (`:1178+`) and filled media is written through the persistent media store. A restart between the probes (consistent with Render spin-down) explains it; `errored=0` throughout. The 01:01:42Z pass (sweep=36, filled 0) is a low-yield archive sweep — the structurally expected outcome over the media-poor mix documented in §Consequences, now bounded.

**Relevance to root cause:** the instance-count driver diagnosed here remains the dominant volume factor; prod's single persistent instance shows a healthy, bounded gap loop. This ticket's recommendations that became code (canonical single instance, pid/runId trace tags → `78381c3`, bounded retries → `5ff33df`, dead-adapter disablement → `5ff33df`) are on main.

**Owner ruling:** ACCEPT recorded on board t_52863580 (comment #78, 2026-12-12). Ticket-status closure recorded 2026-12-13 (card t_52863580) — the Status header above now reads closed/accepted.