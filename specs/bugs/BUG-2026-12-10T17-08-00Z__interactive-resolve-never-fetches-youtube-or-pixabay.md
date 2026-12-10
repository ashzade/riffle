# BUG-2026-12-10T17-08-00Z — interactive resolve can never fetch YouTube or Pixabay (priority floor vs unset priority)

**Date:** 2026-12-10
**Severity:** high
**Priority:** P1
**Scope:** `server.ts` (`/api/media/resolve`), `server/mediaResolver.ts`, `server/mediaSources/youtube.ts`, `server/mediaSources/pixabay.ts`, `src/services/wikipediaService.ts`, `src/services/mediaSuppression.ts`
**Status:** fixed — 2026-12-10, branch fix/interactive-media-priority (RED: missing INTERACTIVE_MEDIA_PRIORITY export → GREEN: 5/5 in tests/interactiveMediaPriority.test.ts)
**Story:** fix
**Origin:** audit 2026-12-10 ("YouTube videos not showing in the app") — full audit notes: `~/.hermes/profiles/riffle-ops/cache/scratch/youtube-audit-report.md`

## Symptom

User report: YouTube videos do not show in the app. Topics harvested live
(client-swiped) and post-report replacements deterministically get **no**
YouTube video, regardless of key validity, quota, or candidate quality.

## Root cause (proven by code path; no API key required)

Two gated libraries share one priority parameter that **no caller ever sets**:

1. `server.ts:1287` — `/api/media/resolve` invokes
   `resolveMediaForCard(..., { mode: 'interactive' })` with no
   `youtubePriority`.
2. `server/mediaResolver.ts:599-600` — the video-hunt step computes
   `ytAllowed = youtubeSpendAllowed(mode, opts.youtubePriority)` and
   `pxAllowed = pixabaySpendAllowed(mode, opts.youtubePriority)`.
3. `server/mediaSources/youtube.ts:134-135`:

   ```ts
   const floor = Number(process.env.YOUTUBE_PRIORITY_FLOOR || 0.5);
   if (mode === 'interactive' && (youtubePriority ?? 0) < floor) return false;
   ```

   `(undefined ?? 0) < 0.5` → **always false** → YouTube is skipped on every
   interactive resolve.
4. `server/mediaSources/pixabay.ts:104-106` — same shape, same default floor
   (`PIXABAY_PRIORITY_FLOOR || YOUTUBE_PRIORITY_FLOOR || '0.5'`), same
   unset-priority comparison → **Pixabay is skipped too**.

Grep-verified: **no call site anywhere in the repo sets `youtubePriority`**
(only reads in `mediaResolver.ts` and the two adapters). The parameter was
planned (typed at `mediaResolver.ts:162`, threaded at `:415`, `:826-831`,
`:882`) but never wired to a producer.

### Affected callers (all interactive)

- `src/services/wikipediaService.ts:247` — live topic harvest (`/api/media/resolve`).
- `src/services/mediaSuppression.ts:395` — post-report replacement media.

Both POST to `/api/media/resolve`, which is the only server entry that sets
`mode: 'interactive'`. Ingest runs are unaffected (ingest bypasses the floor
check), which is why `logs/media_resolution.jsonl` shows ingest-side YouTube
hits while the user-visible path shows none.

### Why this is the primary cause of the report

- Deterministic and total: 0% of interactive resolves can ever query YouTube,
  since the floor logic landed (`2b36577`, 2026-11-15).
- Independent of the (separately validated) API key, quota state, and the
  Dec-9 quality gates (R8/R9) — candidates are never fetched, so no gate
  downstream can be blamed or exonerated from this path.
- Frontend rendering is cleared: the pool holds 22 YouTube entries and
  `RiffleMediaViewer` renders `youtubeVideoId` embeds correctly.

## Secondary finding (separate, lower priority — track here or split)

Ingest-side YouTube supply also collapsed Dec 5–9 (trace log: 0 hits Dec 6–7;
398 `skipped / not_gated 'selective spend'` on Dec 3; `youtubeSpendAllowed`
ingest slot cap, `ingestUsed=26` on Dec 9). That is a budget/policy question,
not a correctness bug; the R9 `topicCategories` gate was audited and
**downgraded to low risk** (title tokens included in `topicWords`; absent
categories pass).

## Fix plan (TDD)

### Recommended fix — give interactive resolves a real priority (small, policy-preserving)

The floor exists to protect paid/limited API budget (selective spend, Phase
5.2). The bug is the missing producer, not the floor. Wire it:

1. **RED** — `tests/` (extend the existing resolver/budget tests):
   - `resolveMediaForCard` in `mode:'interactive'` **with**
     `youtubePriority >= 0.5` attempts the YouTube adapter (trace step
     present, not `skipped/not_gated`).
   - `mode:'interactive'` with priority unset/0 still skips (floor semantics
     preserved — do not regress the budget guard).
   - `/api/media/resolve` handler passes a priority (see step 2) — assert via
     the resolver stub.
2. **GREEN** — two call sites:
   - `server.ts:1287`: pass `youtubePriority` derived from request context.
     Recommendation: default `1` for interactive resolves — the endpoint is
     already user-latency-bound and the adapters' own slot caps + cooldowns
     bound spend; the floor's purpose (deprioritizing interactive behind
     ingest) is preserved because ingest is never floor-checked.
   - Alternative (smaller blast radius): set `YOUTUBE_PRIORITY_FLOOR=0` /
     `PIXABAY_PRIORITY_FLOOR=0` in env for now. Rejected as the permanent
     fix: it disables the guard for *every* interactive caller and hides the
     missing producer.
   - `src/services/mediaSuppression.ts:395` and `src/services/wikipediaService.ts`
     need no change if the server-side default lands in the handler.
3. **Verify** — `npm run typecheck && npm run lint && npm test`; then a local
   `curl -X POST localhost:<port>/api/media/resolve` for a video-friendly
   topic (e.g. "Kola Superdeep Borehole") returns a `youtube` trace step with
   a candidate or a quality-gate reject — never `not_gated 'selective spend'`.

### Explicitly out of scope

- Rebalancing the ingest `selective spend` budget (secondary finding above).
- R8 `YOUTUBE_MIN_VIEWS` / R9 `topicCategories` tuning (audited: not the
  cause; revisit only if empties persist after the floor fix).
- API key handling (key validated by user out-of-band; the sandbox's
  "API key not valid" observations were retracted as a network-path artifact).

## Evidence index

- `server/mediaSources/youtube.ts:131-137` — `youtubeSpendAllowed` floor check.
- `server/mediaSources/pixabay.ts:101-108` — same-shape floor check.
- `server.ts:1287` — the only interactive resolve entry; no priority passed.
- `src/services/wikipediaService.ts:247`, `src/services/mediaSuppression.ts:395` — interactive clients.
- `logs/media_resolution.jsonl` — ingest hits vs interactive starvation; Dec 3–9 spend-gate skips.
- `data/contentPool.json` — 22 `mediaSource: youtube*` entries (supply exists from ingest era; display path works).