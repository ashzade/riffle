# AUDIT-CHECKLIST — numbered inventory of the THINGS TO FIX items

**Extracted:** 2026-12-11 by riffle-ops (task t_7678b5c7) · **N = 12 items**
**Sources:** `docs/AUDIT_REPORT_SIMPLIFIED.md` §1 ("Things to Fix" table rows 1–5 + "De-scope / cut" subsection rows 6–10), derived from `docs/AUDIT_REPORT.md` (task t_42f60553, codebase audited at commit `98b5e26`). Both AUDIT files are currently **untracked** in the repo's main working tree (`/Users/ashzade/Projects/riffle/docs/`); neither exists in any git branch.
**Reference code state:** `main` at `9e77585` ("fix(audit): land the five verified audit fixes"). Line numbers below are current on `main` unless marked *(audit-time)*.
**Out of scope:** `AUDIT_REPORT.md` §5 items that are not part of §1 of the simplified action list — QW4 (surface the sourcing story), SD1–SD5 (strategic differentiators), §2 Gaps to Fill, §3 Feature Recommendations. Only §1's numbered rows are inventoried here.
**Verification halves:** FIRST HALF = items **1–6** · SECOND HALF = items **7–12**.

**Splitting note:** source rows 3 and 5 each contained two independent claims and were split per the extraction spec (row 3 → items 3+4; row 5 → items 6+7). Source-row mapping: row 1→1, row 2→2, row 3→3+4, row 4→5, row 5→6+7, rows 6–10→8–12.

**Known-state notes** are unverified pointers recorded from kanban task t_3df441b0's handoff (the implementation run); verifiers must confirm against code, not trust them.

---

## Item 1 — Make funnel telemetry trustworthy

- **Claim (as stated):** "Make funnel telemetry trustworthy. Align deckCompleted/deckOpened semantics (currently 624 completions vs 99 opens), reconcile the shareLandingDeepRate anomaly, add metric versioning." — SIMPLIFIED §1 row 1; source `[QW1] ← [F4, F12]`; full report §5.1 QW1 + §3 F4 (deckCompleted=624 vs deckOpened=99, rate 6.3×; shareLandingDeepRate=0.98 vs overall deeperActionRate=0.013).
- **Files / symbols:** `server/analyticsStore.ts` (funnel counters `deckCompleted` ~line 106; `METRICS_VERSION` line 28; `funnelCountersSpanVersions` line 916; root-cause comment line 497); `server.ts` `GET /api/telemetry/metrics` (main line 1392); `PRODUCT.md:18-22` (north-star DCR; admits no metric versioning); live probe evidence: `GET /api/telemetry/metrics` (audit F4/F12).
- **Done properly:** (1) deckCompleted/deckOpened semantics aligned, or the divergence root-caused and documented in code with an explicit owner decision on the fix path; (2) shareLandingDeepRate anomaly reconciled (read-through vs deliberate-depth split); (3) a metrics version marker exists and is emitted with funnel payloads; (4) a regression test pins all of the above.
- **Known state at extraction (unverified):** landed on main via `9e77585` — `METRICS_VERSION = 2` at `server/analyticsStore.ts:28`, era-mix flag at `:916`, root-cause comment at `:497`, `tests/metricsVersioning.test.ts`. Per t_3df441b0, full deckCompleted/deckOpened nesting was deliberately deferred (needs per-deck correlation = re-architecture, assumption A1, or a destructive reset — owner decision, not guessed). Verify whether criterion (1) counts as done or partial.

## Item 2 — Lock the internal GET endpoints behind ADMIN_API_KEY

- **Claim (as stated):** "Lock the six unauthenticated internal GET endpoints (sourcing review queue, reported-media, telemetry, media coverage/gaps, feed review queue) behind the same ADMIN_API_KEY gate the POST side already uses." — SIMPLIFIED §1 row 2; source `[QW2] ← [F3]`; full report §3 F3 + §5.1 QW2 (545KB of internal sourcing content publicly readable).
- **Files / symbols (current main `server.ts`):** `GET /api/media/gaps` (:794), `GET /api/media/coverage` (:821), `GET /api/reported-media` (:840), `GET /api/telemetry/metrics` (:1392), `GET /api/feed/review-queue` (:1570), `GET /api/sourcing/review-queue` (:1587). Audit-time line refs *(at 98b5e26)*: `server.ts:791, 818, 832, 1384, 1562, 1579`.
- **Done properly:** every one of the six GETs requires `ADMIN_API_KEY` (`requireAdminAuth`), OR any exception is explicitly documented as deliberate and pinned by a test; a regression test exists proving unauthenticated requests are rejected.
- **Known state at extraction (unverified):** landed via `9e77585` — five of six gated with `requireAdminAuth`; `/api/reported-media` (:840) deliberately left public and pinned by `tests/adminGetGate.test.ts` (per t_3df441b0 run-68 comment). Verdict hinges on whether the documented exception is acceptable, not on a mechanical 6/6 count.

## Item 3 — Get the test suite green

- **Claim (as stated):** "Get the test suite green — 27/814 tests fail on one harness-level failure mode ('axe global absent after navigation')." — SIMPLIFIED §1 row 3, first claim; source `[QW3] ← [F1]`; full report §3 F1 (814 run / 783 pass / 27 fail / 4 skip, exit 1; suite >13 min).
- **Files / symbols:** `tests/a11yGate.test.ts`, `tests/browserGate.ts` + `tests/browserGate.test.ts`, `scripts/run-tests.sh` (invoked by package.json `"test"` script); repo rule: AGENTS.md "Never proceed on red Preflight".
- **Done properly:** `npm test` exits 0 with no "axe global absent after navigation" harness failures; the audit's single failure mode is gone (fixed, or root-caused as environment-specific with a documented remedy — assumption A2 was never root-caused).
- **Known state at extraction (unverified):** suite green on main — t_3df441b0 final preflight at `0fb7331` was 874 run / 870 pass / 0 fail / 4 skip, landed via `9e77585`; the audit's 27 failures were observed on a different lineage than the branch that landed the fixes. Re-run the suite to confirm at current main.

## Item 4 — Add minimal component-test coverage for feed/deck surfaces

- **Claim (as stated):** "Then add minimal component-test coverage for feed/deck surfaces." — SIMPLIFIED §1 row 3, second claim; source `[QW3] ← [F11]`; full report §3 F11 (no testing-library/vitest/jsdom; all UI verification rides on the browser-gated a11y suite).
- **Files / symbols:** `package.json` devDependencies (still no testing-library/vitest/jsdom on main — coverage was added via the repo's existing `react-dom/server` pattern); `tests/feedDeckSurfaceRender.test.ts` (landed); rendered surfaces: `src/components/cards/NarrativeHookCard.tsx`, `src/components/cards/StatementTwistCard.tsx`, `src/components/cards/SummaryCard.tsx`.
- **Done properly:** at least one render-level test per key feed/deck card surface, running in the default `npm test` suite without a browser harness; failures there would catch a render regression on those surfaces.
- **Known state at extraction (unverified):** landed via `9e77585` — `tests/feedDeckSurfaceRender.test.ts` covers hook + summary surfaces (t_1171b977 review). Check whether StatementTwistCard is covered or explicitly excused.

## Item 5 — Diagnose and repair media gap-fill

- **Claim (as stated):** "Diagnose and repair media gap-fill — 0 of 30 attempted slots filled, demand queue growing (258→264 in one hour). Root cause unknown." — SIMPLIFIED §1 row 4; source `[F2, SD2]`; full report §3 F2 (live `GET /api/feed/health` + `GET /api/media/gaps`, 2026-12-11 17:32Z).
- **Files / symbols:** `server/mediaResolver.ts` (gap queue / resolution); `server.ts` `GET /api/media/gaps` (:794), `POST /api/media/gaps/run` (:766); root-cause tickets under `specs/bugs/`; repair commits on main: `5ff33df` (bound gap-queue retries, disable dead adapters), `78381c3` (tag resolution trace lines with caller and pid), `7a7ab09` (videoLicense=creativeCommon on cc_only searches).
- **Done properly:** (1) root cause(s) documented in `specs/bugs/` tickets; (2) gap-fill attempts now fill slots (>0 of N) or a blocking constraint is documented with an owner decision; (3) demand queue no longer grows unbounded (bounded retries); (4) a way to observe fill results exists (health/gaps endpoints or trace logs).
- **Known state at extraction (unverified):** root-caused + repaired and already on main (`5ff33df`, `7a7ab09`, `e462a3f` + 4 bug tickets) — independently verified by t_b7890c07 at main `7a7ab09`; post-deploy trace watch noted as operational follow-up.

## Item 6 — Fix save-before-handshake round-trip ordering

- **Claim (as stated):** "Fix save-before-handshake round-trip ordering" — SIMPLIFIED §1 row 5, first claim; source `[F10]`; full report §3 F10 (save click fires `POST /api/bookmarks` **before** `device-handshake`; works via retry but wastes a round-trip; impact SUSPECTED, assumption A5).
- **Files / symbols:** `src/services/bookmarkService.ts` (`mirrorBookmarkMutation()`), `src/App.tsx`; regression test `tests/bookmarkHandshakeOrder.test.ts`.
- **Done properly:** the bookmark mirror handshakes before calling `POST /api/bookmarks`; any 401 retry is bounded (exactly one); pinned by a regression test; ordinary save works on the first try.
- **Known state at extraction (unverified):** landed via `9e77585` (fix commit `7cf1d9f` lineage) — verified by t_44d8cd46: handshakes before mirroring, exactly one bounded 401 retry, warn-path documented.

## Item 7 — Check whether media-failure reporting is noisy

- **Claim (as stated):** "check whether media-failure reporting is noisy (2 silent failures during ordinary browsing)" — SIMPLIFIED §1 row 5, second claim; source `[F10]`; full report §3 F10 (2 `/api/media/failure` events fired during ordinary browsing with no visible impact; behavior CONFIRMED, impact SUSPECTED).
- **Files / symbols:** `server.ts` `POST /api/media/failure` (:718); client reporters `src/services/mediaSignal.ts`, `src/components/media/RiffleMediaViewer.tsx`.
- **Done properly:** a documented verdict with evidence — either noise confirmed and suppressed/fixed, or a documented negative result (not reproducible / acceptable rate) stating what was observed and why no change was made.
- **Known state at extraction (unverified):** per t_3df441b0 handoff, "failure-noise question answered as documented negative result" — landed with the fix branch; locate the written verdict and verify it exists and cites evidence.

## Item 8 — Consolidate to one content pipeline (de-scope)

- **Claim (as stated):** "Consolidate to one content pipeline — retire or consciously repair the idle Python `riffle-pipeline/` (empty publish dir, loop never runs)." — SIMPLIFIED §1 "De-scope / cut" row 6; source `[DC1] ← [F5]`; full report §3 F5 + §5.3 DC1; owner decision pending ("Python pipeline: retire or repair?" — SIMPLIFIED Decisions Needed #3, assumption A4).
- **Files / symbols:** `riffle-pipeline/` (Python pipeline: `src/`, `config/`, `pyproject.toml`, `out/`); `package.json` scripts `deck:loop` / `deck:once` (still present on main, both `cd riffle-pipeline && .venv/bin/riffle loop`); audit-time loop wiring *(at 98b5e26)*: `server.ts:362-387`; TS pipeline counterpart: `server/sourcing/*`. Note: the audit's cited publish path `riffle-pipeline/out/riffle` no longer exists on disk (out/ now contains `published/`, `loop/`, `curation/`, etc.) — re-check current publish state.
- **Done properly:** EITHER `riffle-pipeline/` retired (removed/archived, npm scripts removed) with all sourcing on the TS pipeline, OR consciously repaired with the loop actually running (evidence: non-empty publish output + process), AND the retire-or-repair decision documented.
- **Known state at extraction (unverified):** NOT implemented — owner directive "Do not implement anything beyond 'Thing to fix'" (t_3df441b0 scope note); npm scripts still present on main; decision pending.

## Item 9 — Remove the dead Firebase Auth layer (de-scope)

- **Claim (as stated):** "Remove the dead Firebase Auth layer (`src/firebase.ts`, firebase config, firestore rules); decide the Firestore blocklist's fate." — SIMPLIFIED §1 "De-scope / cut" row 7; source `[DC2] ← [F6]`; full report §3 F6 + §5.3 DC2 (`getAuth`/`signIn` outside `firebase.ts` = 0 hits; leftover AI-Studio Firebase project `smartscroll-513413`).
- **Files / symbols:** `src/firebase.ts` (dead `getAuth` export); `firebase-applet-config.json`; `firestore.rules`; `package.json` (`firebase` ^13.3.0 dependency, `@firebase/eslint-plugin-security-rules` devDependency); Firestore blocklist writer `src/services/mediaSuppression.ts:371` (`writeReportedMediaToFirestore`).
- **Done properly:** `src/firebase.ts` deleted with `getAuth`/`signIn` still at 0 references repo-wide; firebase config + rules removed OR the Firestore blocklist migrated to Postgres with the decision documented; `firebase` dependency dropped if unused.
- **Known state at extraction (unverified):** NOT implemented — owner directive; all files still present on main; blocklist-fate decision pending.

## Item 10 — Cut the heavy PNG share payload (de-scope)

- **Claim (as stated):** "Cut the heavy PNG share payload (html2canvas + qrcode); Web Share + deep link already works." — SIMPLIFIED §1 "De-scope / cut" row 8; source `[DC3]`; full report §5.3 DC3 (deep-link share `/?t=<cardId>` already works end-to-end; `riffle-new-vision.md:82-84`).
- **Files / symbols:** `package.json` dependencies (`html2canvas` ^1.4.1, `qrcode` ^1.5.4, `@types/qrcode`); `src/utils/share.ts`; `src/utils/categoryGradients.ts` (html2canvas/qrcode references).
- **Done properly:** html2canvas + qrcode removed from `package.json` and all import sites (or consciously kept with a documented rationale); Web Share + deep-link flow still works (build + existing tests green).
- **Known state at extraction (unverified):** NOT implemented — owner directive; both dependencies still present on main.

## Item 11 — Merge the duplicate menu components (de-scope)

- **Claim (as stated):** "Merge the two duplicate menu components (CardMoreMenu + CardOverflowMenu) into one." — SIMPLIFIED §1 "De-scope / cut" row 9; source `[DC4] ← [F9]`; full report §3 F9 (CardMoreMenu.tsx 164 ln + CardOverflowMenu.tsx 288 ln, both live and both imported).
- **Files / symbols:** `src/components/CardMoreMenu.tsx`, `src/components/CardOverflowMenu.tsx`; consumers importing them: `src/components/SaveButton.tsx`, `src/components/cards/NarrativeHookCard.tsx`, `src/components/cards/StatementTwistCard.tsx`, `src/components/cards/SummaryCard.tsx`.
- **Done properly:** exactly one menu component remains; the duplicate is deleted; every consumer imports the survivor; suite green (no dangling imports).
- **Known state at extraction (unverified):** NOT implemented — owner directive; both components still present on main.

## Item 12 — Trim the operator surface until public beta (de-scope)

- **Claim (as stated):** "Trim the operator surface until public beta: ~20 env knobs, admin API with no consumer/UI." — SIMPLIFIED §1 "De-scope / cut" row 10; source `[DC5]`; full report §3 bloat notes + §5.3 DC5 (7 `FF_*` flags, per-source media kill switches, 6 `RIFFLE_LOOP_*` vars; `.env.example` 150+ lines; review queues are raw JSON, one 545KB; `PRODUCT.md:35`, `specs/product/SCOPE_LATEST.yaml:119`).
- **Files / symbols:** `.env.example` (155 lines on main; 11 `FF_*`/`RIFFLE_LOOP` lines plus per-source kill switches); admin endpoints in `server.ts` (`/api/sourcing/review-queue` :1587, `/api/feed/review-queue` :1570, `/api/media/gaps/run` :766, plus curate/refresh/chapter-hydrate family); `PRODUCT.md:35`; `specs/product/SCOPE_LATEST.yaml:119`.
- **Done properly:** env knobs consolidated/removed toward a beta-sized surface OR the admin API given the smallest viable UI or consciously deferred — with the choice documented; `.env.example` reflects the trimmed surface.
- **Known state at extraction (unverified):** NOT implemented — owner directive; `.env.example` still 155 lines on main.

---

*Extraction-time reference state: main `9e77585` · this worktree branch `wt/t_7678b5c7` at `0c0ad8f` · implementation history: t_3df441b0 (branch `riffle/t_3df441b0-implement-things-to-fix-in-docs-audit_re`, unlanded at extraction, squash-landed to main as `9e77585`).*