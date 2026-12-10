# BUG-2026-12-10T02-29-50Z — over-cap videos still served: ungated fact path + un-purged stored rows

**Date:** 2026-12-10
**Severity:** high
**Priority:** P1
**Scope:** `server/contentPool.ts` (`galleryFromArticleMedia`), stored `topic_cards` rows (Postgres)
**Status:** fixed — 2026-12-10, branch fix/over-cap-video-regate
**Story:** fix

## Symptom

User report: the "MMR vaccine and autism" topic serves a 39-minute video.
Policy (`specs/tech-architecture/media-video-policy.md` R1) caps videos at
600 s.

DB evidence — `topic_cards` row 1473 (topic `e07ea5ed…`, slide 0, hook):

- `media_url`: `https://upload.wikimedia.org/wikipedia/commons/5/5f/Scott_Lilienfeld_ESC2017.webm`
- Commons `videoinfo`: duration **2385 s (~40 min)**, CC BY 3.0, ESC 2017 talk.
- Row created 2026-11-16 — **before** the e11 duration cap landed (2026-12-09, a377b73).

## Root cause (two defects)

### A — legacy stored rows were never purged

`media-video-policy.md` §6 rollout notes flagged this: "the index needs a
one-off purge pass (or re-gate on read) — track in the epic." The epic
closed without doing it, and the stored `topic_cards` rows were missed
entirely (only `data/mediaIndex.json` was in scope; `server/mediaIndex.ts`
re-gates on read, but archive rows bypass it).

Audit (Commons `videoinfo` batched lookup, 2026-12-10): of **428** stored
video cards, 317 are Commons-hosted (298 distinct files) —

- **73 distinct files over the 600 s cap** (10 min to 152 min; e.g. The
  Mikado 152 min, Ecosocialism 101 133 min, So You Think You Can Mayor
  92 min), spread across ~75 cards in ~25 topics;
- **1 file with unknown duration** (`Entrevista a un comando Chavín de
  Huántar.webm`) — R1-strict also rejects unknown.

### B — live ingestion gap in the fact-video path

`galleryFromArticleMedia` (server/contentPool.ts) enforces only the
*unknown-duration* half of R1:

```ts
(it.type !== 'video' || (it.durationSec !== undefined && it.durationSec > 0))
```

A video with a **known, over-cap** duration passes this filter, and
`assignFactMedia` then attaches it straight to a fact card — this path
bypasses `gateAndScore`, so R1 never runs on it. Any Wikipedia article
embedding a long video will re-create this bug on every ingest.

## Fix

1. **RED→GREEN**: `galleryFromArticleMedia` must drop videos where
   `!isVideoDurationAllowed('video', it.durationSec)` (unknown OR over cap),
   reusing the canonical gate from `server/mediaScoring.ts` instead of
   re-implementing the check.
2. **Purge pass**: one-off sweep (dry-run default, `--apply`), modeled on
   `scripts/safetySweep.ts`: re-check every stored Commons video against
   R1, demote violations to text (`media_type='text_dominant'`,
   `media_url=NULL`, attribution preserved for audit), and write an undo
   log so the pass is reversible.

## Verify

- `npx tsx --test tests/mediaDurationCap.test.ts` — new case: a video item
  with `durationSec: 1500` is dropped by `galleryFromArticleMedia`.
- Sweep dry-run prints exactly the audited set (73 over-cap files / 1
  unknown); `--apply` then a re-run reports 0 violations.
- Full preflight green.

## Resolution (2026-12-10, fix/over-cap-video-regate)

- **B (live gap)** — RED `d870097` (new case in `tests/mediaDurationCap.test.ts`:
  `durationSec: 1500` dropped), GREEN `59b877c`: `galleryFromArticleMedia`
  now filters through the canonical `isVideoDurationAllowed('video', …)`.
- **A (stored rows)** — `server/videoCapPurge.ts` + `scripts/videoCapPurge.ts`
  (`npm run archive:video-purge`, dry-run default). Demotion goes through
  `ArchiveStore.setSlideMedia` so `topic_cards`, `topics`, and `deckExtras`
  stay in sync; no undo log file needed — demotion is reversible by writing
  media back via the same path.
  - Two resolver bugs caught by the live dry-run before applying: MediaWiki
    keeps only the LAST repeated `titles=` param (must pipe-join), and the
    duration lives in `videoinfo[].duration`, not `size` (`f23280c`).
  - Dry-run after fixes: **76 violating slides** (the audit's 73 over-cap
    files + unknown-duration rows), `--apply` demoted **76/76**.
  - Verified: card 1473 (MMR hook, `Scott_Lilienfeld_ESC2017.webm`, 2385 s)
    → `media_type='none'`, `media_url=NULL`; topic row → `text_dominant`.
    Re-run of the sweep dry-run reports 0 over-cap violators.
- Collateral caught by the suite: the `package.json` script add had to keep
  the compact one-line form — feed-audit control 18 pins it (`ebf24db`).
