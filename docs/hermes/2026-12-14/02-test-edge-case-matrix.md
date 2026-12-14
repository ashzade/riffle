# 02 — Test & Edge-Case Matrix (v2, 2026-12-14)

Supersedes `docs/hermes/02-test-edge-case-matrix.md` (2026-12-06) as the
operative matrix. Current inventory (verified): **103 test files, 893 tests**
at `main` @ `d71d259`, run by `scripts/run-tests.sh` (globs `tests/*.test.ts`
only — worktree copies are excluded), adjudicated by
`scripts/lib/tally-guard.mjs`.

## 0. Measured baseline signature (2026-12-14, no browsers installed)

```
tally guard: tests=893 pass=842 fail=1 skipped=46 cancelled=4
```

- `fail=1` + `cancelled=4` = `a11yOracleCoverage` (no Chromium /
  `IMPECCABLE_BROWSER`) + `headlessBrowserReap` (harness died). Prereq gaps,
  not regressions.
- `skipped=46` = six browser-gated files skipping with reasons by design
  (`a11yGate`, `a11yHideCommit`, `a11yHitTargets`, `attributionBudget`,
  `attributionReadinessRace`, `feedAuditGate`).
- **Action:** after browsers are installed (01 §1), re-run and record the new
  green baseline (~889 expected — estimate only, verify). Until then, any
  "suite is green" claim is unverified.

## 1. Addressed since Dec 6 — do NOT re-propose (verified against inventory)

| Dec-6 gap / question | Resolution |
|---|---|
| "Does a Firestore blocklist exist? Verify and pin" (Dec-6 §D) | Moot + covered: blocklist is Postgres (`77e444b`, ADR-0008); `mediaReportContract`, `mediaReporting`, `mediaReportSignal` test it |
| Sensitive-topic policy contradiction (Dec-6 C2) | Pinned: ADR-0004 — content note + no graphic imagery; hard-ban list unchanged (VISION ethics) |
| Narrative cards unrendered in tests (StatementTwist P0) | `feedDeckSurfaceRender` covers NarrativeHookCard + SummaryCard + StatementTwist (b2b865a, mutation-checked) |
| Metrics not versioned (false comparability) | `metricsVersioning` + `METRICS_VERSION=2` (`server/analyticsStore.ts`); semantics alignment still open (QW1, owner decision) |
| Admin GETs ungated | `adminGetGate` pins the 5 gated GETs + the deliberate `/api/reported-media` exception |
| Bookmark handshake race | `bookmarkHandshakeOrder` |
| End-note vacuity (copy built from exported strings) | `endOfDeckHonesty` exists — verify it covers the vacuous-assertion family before adding new |
| Video policy (R9/R10) | `youtubeGateRejections`, `youtubeIntroVideoGate`, `youtubeLicenseParam`, `youtubeQuality`, `mediaSemanticJudge`; duration cap: `mediaDurationCap`; PR #13 added `youtubeStatusGates` + `backfillIntroVideos` |
| Harness false-greens (A2 family) | `tallyGuard`, `browserGate` (shared probe, BUG-2026-12-08 cause A), `postDeploySmoke`, `smokeBootBudget` |

## 2. Still-open gaps (verify scope before generating — some may be covered)

From Dec-6 §F, cross-checked against the inventory; each needs a 10-minute
scope check, not a blind write:

1. **DCR window boundaries** — `diveDeeperDcr` exists; does it cover window
   edges (session start/end, clock skew, dedupe of repeat conversions)?
2. **Feed prefetch under pool exhaustion** — `contentPoolSeams` exists; does
   it cover "prefetch hits an empty pool mid-session" (the latched-emitter
   lesson, e02)?
3. **Concurrent bookmark writes** — `bookmarkHandshakeOrder` covers ordering,
   not concurrency; likely still a gap.
4. **Share link to a retired/duplicate topic** — `dedupeTwinRedirect` covers
   alias twins; verify the "share `/?t=` for an alias row" path.
5. **Telemetry queue overflow/backpressure** — no obvious file; likely gap.
6. **Repair-loop termination** — `deckRepair` exists; verify it asserts the
   loop stops (Dec-6 P0#3: repair bypassed judge rejection — status unverified
   since DC1's repairs).
7. **Golden-set regression gate** — confirmed open:
   `riffle-pipeline/config/golden-baseline.json` still missing (01 §1).

## 3. New edge cases from post-Dec-6 changes (generate these)

1. **`backfillIntroVideos` rerun/idempotency** — running twice on a stamped
   archive must be a no-op; partial-failure resume; interaction with the
   double-row alias (`count articles, not rows`).
2. **YouTube status gates (e11s01 in flight)** — R1–R4 adapter duties + hard
   duration cap at the choke point: boundary durations (cap±1s), expired/
   private/region-locked videos, `videoCaption=creativeCommon` ordering after
   PR #12 (`t_a6bb155f` must land after).
3. **Relevance gate boundaries** — `nameCoverage >= 0.5` (`YOUTUBE_MIN_RELEVANCE`)
   at exactly 0.5 and 0.49; channel floor `YOUTUBE_MIN_SUBSCRIBERS=1000` at
   exactly 1000; Gemini-judge (R10) failure ⇒ deterministic fallback, never a
   pass-by-default.
4. **Drama-scene/conspiracy clips** — known residual: deterministic gates pass
   them; the judge is the only net (`t_8005c6a8` follow-up). Add fixture-based
   regression cases when the quality filter lands.
5. **Browser-absent behavior matrix** — document (or unify) why
   `a11yGate`-family skips while `a11yOracleCoverage`/`headlessBrowserReap`
   fail hard without a browser. A test that fails for a prereq reason and one
   that skips for the same reason are a contract inconsistency; either is
   fine, but it should be deliberate and written down.
6. **Worktree-pollution resilience** — `eslint .` scanning untracked
   `.worktrees/` broke `npm run lint`/`check` (01 §4.1). A contract test
   (lint-scope or CI-hygiene) would catch the next accumulation; alternatively
   the owner folds the worktrees and adds an eslint ignore.
7. **Growth-batch yield accounting** — first batch measured 7/144 (~5%);
   `TARGET_NEW_CARDS=36` at ~23% utilization. Tests around harvest accounting
   should assert **article counts** (canonical rows only), never row counts —
   the ×2 alias trap is measured, not theoretical.

## 4. Boundary-input matrix (functional / boundary / error-auth-network / regression)

### 4a. Functional flows (happy paths that must stay green)

| Flow | Cases |
|---|---|
| Feed → deck | hook ≤ 45 words/260 chars; fact cards 160–220 chars, sentence-boundary splits only; 5–10 fact cards app-chunked (ADR-0007 floor/cap); pipeline decks 12–30 ride whole via provenance marker |
| Depth actions | each of the 6 DCR converters emits + counts; `CITATION_CLICK`/`DECK_OPENED` never count toward DCR (`adr0003SourceClicks`) |
| Share | `/?t=<cardId>` round-trip; OG preview server-rendered; receiving client reconstructs from pool |
| Save/report | bookmark private per-device; `POST /api/report` single write path → Postgres blocklist; reported topic disappears from feed for that device (and globally where designed) |
| Onboarding | intro card first-visit-only; gesture help; capped contextual tips |

### 4b. Boundary inputs

| Boundary | Edge cases to generate/run |
|---|---|
| Deck sizes | exactly 5 and 10 fact cards; 4 and 11 (must clamp or reject, never render half); hook at 45 words / 260 chars ±1 |
| Text | 160-char and 220-char fact boundaries; single-sentence facts; empty section extraction (lossy-by-construction honesty) |
| Media | every rung of the fallback ladder fails → gradient plate reads as intentional (headless screenshot at 390×844); `mediaSlotInvariants`, `factMediaDedupe` |
| Time | DCR window edges; `POOL_REFRESH_INTERVAL_HOURS` 24 h/6 h clocks; `BOOT_STEP_TIMEOUT_MS=45000` overshoot; `SMOKE_TIMEOUT=30` |
| Identity | JWT at day 364/365; two devices, same topic; retired-device bookmarks |
| Coverage floor | lines at exactly 65 (passes), 64.9 (fails) — ratchet order per 01 §2.4 |

### 4c. Error / auth / network states

| State | Expected behavior | Test anchor |
|---|---|---|
| No/invalid device JWT | handshake mints new; protected routes 401, feed still scrolls | `auth`, `bookmarkHandshakeOrder` |
| `ADMIN_API_KEY` unset | admin endpoints fail closed **503**, never open | `adminGetGate` |
| SSRF guard | disallowed host / private IP / redirect-to-private blocked — **open bug: guard resolves separately from the fetch it protects** (`2026-11-29T04-00-00Z`, TOCTOU family): add a DNS-rebind-style case when fixing | `ssrfGuard` |
| Rate limit | per-device bucket; trust-proxy trap documented (shared LB bucket vs XFF spoof) | `rateLimit` |
| DB down / file mode | `SQL_HOST` unset ⇒ no-op persistence, feed works; `/readyz` `db: down` vs `/healthz` port-open | `postDeploySmoke`, `smokeBootBudget` |
| TLS CA missing | `SELF_SIGNED_CERT_IN_CHAIN` ⇒ fail with actionable message; fix is `SQL_SSL_CA`, never `SQL_SSL=false` | (runbook — 01 §4.6) |
| Gemini 429 / unset key | deterministic pipeline only; no pass-by-default; shared-quota 429s don't corrupt ledger | `aiCuratorFallback`, `aiModels` |
| Media adapter dead | `deadAdaptersDisabled`; cascade falls to next rung | `deadAdaptersDisabled`, `mediaGaps` |
| Firestore-era env var | `DISABLE_REMOTE_FIRESTORE_SYNC=1` still honored as legacy kill switch (documented name) | `mediaReporting` |

### 4d. Regression scenarios (the ones that bit before)

1. Tally-guard false-green family: cancelled/skipped-hidden runs (A2, BUG-2026-12-08).
2. CDP port collisions (9334/9541/9556) when suites run concurrently — serialize browser suites; never kill foreign servers.
3. Worktree prereq cascade (~27 failures without `node_modules`/`.env` symlinks) — symlink before running gates in any worktree.
4. Lint-scope pollution (`.worktrees/`) — new; see §3.6.
5. Vacuous copy assertions (end-note pattern built from exported strings) — `endOfDeckHonesty` scope-check first.
6. `land-branch.sh` squash merges break ancestry — "unmerged tip" ≠ "unmerged work"; verify with `git cherry`/diff before any worktree cleanup.
7. Golden-G12 status consistency (`golden-g12-status-consistency.sh`) + `specYamlParses` after any `specs/` edit.
8. pi config drift — `agentGraphSchema` pins settings/models/graph schema; run after any `~/.pi` change.
9. Release-1.9.0/PR #13 merge: re-run `youtubeStatusGates` + `backfillIntroVideos` together with `mediaDurationCap` (choke-point cap interacts with status gates).
10. `metricsVersioning` after any analytics-definition change (QW1 semantics alignment will touch this).

## 5. Execution plan (who runs what)

- **Now (no browsers):** run §4a/§4b/§4c unit-level cases that don't need a
  browser; everything in `tests/` except the two browser-hard files is
  runnable today.
- **After browser install (owner OK):** full suite + `a11y:audit` +
  `feed:audit`; record the new green baseline in this file.
- **Code-generating work** (new tests in §2/§3): per the standing rule, these
  are handed to **rex/pi** as scoped stories — one story at a time
  (`specs/state.yaml` currently `e11s01`), landed via the repo's
  `scripts/land-branch.sh`. This pack plans; it does not write tests.