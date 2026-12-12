# AUDIT-RESULTS — verified status of the THINGS TO FIX items

> **Verification pass:** 2026-12-11. Every status below was **checked against the code**, not assumed: each item was independently verified against the source tree at `main` @ `9e77585` ("fix(audit): land the five verified audit fixes") by two verification tasks (t_c9c13ec5 items 1–6, t_fc74f7c1 items 7–12), one finding card per item, each citing file:line evidence. Item 3 was additionally confirmed by a fresh full `npm test` run during verification. Consolidated here by t_cf4aab85.
>
> **Addendum (2026-12-11, re-verified at `49e7ead`):** Item 7 upgraded **PARTIAL → FIXED** — `49e7ead` landed `specs/verifications/MEDIA-FAILURE-NOISE-CHECK.md`, the durable verdict record the Item-7 fix below asked for. Items 1–6 and 8–12 re-checked against `49e7ead`: unchanged (no code commits since `9e77585`). Verdict counts and the Item-7 rows below updated accordingly.

> **Addendum (2026-12-12, re-verified at `b2b865a`):** Item 4 upgraded **PARTIAL → FIXED** — `b2b865a` (card t_d09c101b) landed the missing StatementTwistCard render test in `tests/feedDeckSurfaceRender.test.ts`, closing QW3's last coverage gap. Mutation-checked (RED on a mutated sourcing affordance, GREEN restored); full suite 877 run / 873 pass / 0 fail / 4 skip at land. Items 1–3 and 5–12 re-checked against `b2b865a`: unchanged. Verdict counts updated accordingly. Separately, the A2 harness assumption (AUDIT_REPORT.md §6) gained a documented environmental cause + remedy — see the A2 note there (recurrence root-caused 2026-12-12: worktree with empty `node_modules` reproduces the exact "axe global absent" signature).

**Inputs:** `docs/AUDIT-CHECKLIST.md` (N = 12, extracted from `docs/AUDIT_REPORT.md` §1 by t_7678b5c7) · `docs/AUDIT_REPORT.md` (t_42f60553, audited at `98b5e26`) · 12 finding cards (IDs in the table below).

## Verdict counts

| Verdict | Count | Items |
|---|---|---|
| FIXED | 5 | 2, 3, 4, 6, 7 |
| PARTIAL | 2 | 1, 5 |
| NOT FIXED | 5 | 8, 9, 10, 11, 12 |
| STALE DOC | 0 | — |
| **Total** | **12** | items 1–12, each appearing exactly once |

Coverage check: finding cards t_a1241354 (1), t_a323ad57 (2), t_39b3ffa8 (3), t_0cd8934e (4), t_f9de8ac3 (5), t_adb7a619 (6), t_e0c5cd95 (7), t_ff6f88bf (8), t_9fa99c07 (9), t_86f91c13 (10), t_24fb3973 (11), t_b8f2e7af (12) — 12 cards, items 1–12, no gaps, no duplicates.

## Summary table

| # | Claim (as stated in the audit) | Verdict | Evidence pointer |
|---|---|---|---|
| 1 | Make funnel telemetry trustworthy (align deckCompleted/deckOpened, reconcile shareLandingDeepRate, add metric versioning) | **PARTIAL** | Card t_a1241354 — versioning + anomaly fix + test landed (`server/analyticsStore.ts:28`, `:813-815`, `:915-916`; `tests/metricsVersioning.test.ts`); semantics alignment deferred with no recorded owner decision (root cause at `server/analyticsStore.ts:497-515`, counters still independent at `:520-521`) |
| 2 | Lock the six unauthenticated internal GET endpoints behind ADMIN_API_KEY | **FIXED** | Card t_a323ad57 — five GETs gated (`server.ts:794, 821, 1392, 1570, 1587`); `/api/reported-media` is a deliberate, code-documented exception (`server.ts:834-840`) pinned by `tests/adminGetGate.test.ts` |
| 3 | Get the test suite green (27/814 failing on "axe global absent after navigation") | **FIXED** | Card t_39b3ffa8 — fresh full run at `9e77585`: 874 run / 870 pass / 0 fail / 4 skip, exit 0; no axe-global-absent failures; tally-guard prevents false greens (`scripts/lib/tally-guard.mjs`) |
| 4 | Add minimal component-test coverage for feed/deck surfaces | **FIXED** | Card t_0cd8934e + t_d09c101b — NarrativeHookCard + SummaryCard covered (`tests/feedDeckSurfaceRender.test.ts`); the StatementTwistCard gap closed at `b2b865a`: render test asserting `<article>`, twist copy, category label, sourcing + save affordances, and the `//`-leak class-of-bug guard; mutation-checked (RED on mutated sourcing affordance, GREEN restored); suite 877/873 pass/0 fail at land |
| 5 | Diagnose and repair media gap-fill (0 of 30 slots filled, queue growing) | **PARTIAL** | Card t_f9de8ac3 — root causes ticketed + repairs on main (`5ff33df`, `78381c3`, `7a7ab09`, `e462a3f`; 4 fixed bug tickets); retries bounded (`server/mediaGaps.ts:69, 160, 881`); observable (`server.ts:1539`, `:794-817`); but fills>0 undemonstrated post-deploy and 2 root-cause tickets still OPEN with no owner decision |
| 6 | Fix save-before-handshake round-trip ordering | **FIXED** | Card t_adb7a619 — handshake before write (`src/services/bookmarkService.ts:188-206`), cached-token path adds no round-trip, exactly one bounded 401 retry, never silent; pinned by `tests/bookmarkHandshakeOrder.test.ts` |
| 7 | Check whether media-failure reporting is noisy (2 silent failures during ordinary browsing) | **FIXED** | Card t_e0c5cd95 — verdict facts verified on main (fallback-gated reporting `src/components/media/RiffleMediaViewer.tsx:438-447, 673-679, 686-691`; per-URL aggregation `server/mediaFailureLog.ts:24, 82`); the durable record landed with `49e7ead` as `specs/verifications/MEDIA-FAILURE-NOISE-CHECK.md` (addendum re-check) |
| 8 | Consolidate to one content pipeline — retire or repair the idle Python `riffle-pipeline/` (de-scope) | **NOT FIXED** | Card t_ff6f88bf — `riffle-pipeline/` still present; `riffle-pipeline/out/` no longer exists; `package.json` `deck:loop`/`deck:once` point at a missing `.venv/bin/riffle`; no retire-or-repair decision documented (ADR-0005/0007 still describe it as live) |
| 9 | Remove the dead Firebase Auth layer; decide the Firestore blocklist's fate (de-scope) | **NOT FIXED** | Card t_9fa99c07 — dead `getAuth` export still at `src/firebase.ts:2, 24` (0 references outside the file); `firebase-applet-config.json` + `firestore.rules` + `firebase` dep still present; blocklist writer still coupled (`src/services/mediaSuppression.ts:371`) |
| 10 | Cut the heavy PNG share payload (html2canvas + qrcode) (de-scope) | **NOT FIXED** | Card t_86f91c13 — `html2canvas` + `qrcode` still in `package.json` and still used (`src/utils/share.ts:67-69, 211`); the lazy-load mitigation predates the audit (`share.ts:18-21`, 2026-11-22) and is not a response to this item |
| 11 | Merge the two duplicate menu components (CardMoreMenu + CardOverflowMenu) (de-scope) | **NOT FIXED** | Card t_24fb3973 — both components still present (164 + 288 lines); **new finding:** CardOverflowMenu now has zero production importers (only `tests/feedAuditGate.test.ts:574`, `tests/focusContainment.test.ts:131-132`) — the audit's "both live and both imported" is stale; fix is likely a simple delete |
| 12 | Trim the operator surface until public beta: ~20 env knobs, admin API with no consumer/UI (de-scope) | **NOT FIXED** | Card t_b8f2e7af — `.env.example` still 155 lines; all admin endpoints still present (`server.ts:766, 781, 1570, 1577, 1587, 1608`); 0 client callers in `src/`; no trim-or-defer decision documented |

Items 8–12 are the audit's "De-scope / cut" rows: deliberately untouched during the fix run per the owner directive "Do not implement anything beyond 'Thing to fix'" (t_3df441b0). Each needs an owner decision, not just code work.

## Outstanding items (PARTIAL or NOT FIXED)

### Item 1 — Funnel telemetry (PARTIAL)
- **Fix:** Record an explicit owner decision on the deckCompleted/deckOpened fix path — per-deck-correlation re-architecture (audit assumption A1) or a destructive counter reset — or mark the divergence permanently accepted (the `funnelCountersSpanVersions` era-mix flag then stands as the reconciliation mechanism). Home for the decision: a specs/adr entry or the PRODUCT.md metrics section. Change site: `server/analyticsStore.ts:497-521`.
- **Doc correction (stale):** `PRODUCT.md:22` still claims "there is no metric-definition version to re-read them against" — a metric-definition version (`METRICS_VERSION = 2`) now exists and is emitted. Update the sentence to reference `METRICS_VERSION` / `funnelCountersSpanVersions`.

### Item 4 — Feed/deck render coverage (RESOLVED by `b2b865a` — addendum 2026-12-12)
- **Closed:** the missing StatementTwistCard render test landed in `tests/feedDeckSurfaceRender.test.ts` (card t_d09c101b, commit `b2b865a`): renders the real component via the file's `react-dom/server` pattern and pins the reader-facing contract — `<article>` surface, twist copy verbatim, `TIMELINE` category label, `Read the full source article on Wiki` sourcing affordance, `Save this topic on this device` save affordance, plus the `//`-metadata-leak guard (`!/(^|[^:])\/\//` on tag-stripped text; no `story: e06s02`) that pins the comment block at `StatementTwistCard.tsx:127-129` out of rendered text (same bug class as BUG-2026-12-12T17-22-45Z). Evidence: mutation check RED→GREEN (mutated the sourcing affordance, test failed; restored, passed); full suite 877 run / 873 pass / 0 fail / 4 skip at land; isolated re-run on landed main 5/5 pass. All three key deck surfaces (hook, statement/twist, summary) now have default-suite render coverage. No further action.

### Item 5 — Media gap-fill (PARTIAL)
- **Fix:** Run a post-deploy gap pass (or `POST /api/media/gaps/run`) and record the outcome in the bug tickets: fills > 0 of N, or an explicit documented blocker with an owner decision. Then close out the two OPEN investigation tickets — `specs/bugs/BUG-2026-12-11T04-22-00Z__daily-ingest-volume-collapse-dec-5.md` and `specs/bugs/BUG-2026-12-11T12-56-00Z__textdom-surge-nov21-gap-engine-trace-mix.md` — with a fix-or-accept decision from the owner.

### Item 7 — Media-failure noise verdict (RESOLVED by `49e7ead` — addendum)
- **Closed:** the durable verdict doc landed at `specs/verifications/MEDIA-FAILURE-NOISE-CHECK.md` — verdict "NOISE NOT CONFIRMED", stating what was observed (2 events during ordinary browsing), why they were definitive failures rather than noise (fallback-gated reporting + per-URL count aggregation), and why no code change was made. No further action.

### Item 8 — Content pipeline consolidation (NOT FIXED, owner decision needed)
- **Fix:** Get the retire-vs-repair decision and record it in `specs/adr/`. **Retire:** remove `riffle-pipeline/`, the `deck:loop`/`deck:once` scripts (`package.json`), the CI Deck-pipeline job (`.github/workflows/ci.yml:162-164`), and remaining references (`server.ts:393` comment, ADR-0005/0007 scope notes). **Repair:** restore `.venv` (uv sync), run the loop, verify non-empty publish output, document the running configuration.

### Item 9 — Dead Firebase Auth layer (NOT FIXED, owner decision needed)
- **Fix:** Decide the Firestore blocklist's fate, then: **Migrate to Postgres** — move `writeReportedMediaToFirestore`/`fetchReportedMediaFromFirestore`/`subscribeToReportedMedia` (`src/firebase.ts:158` ff., called at `src/services/mediaSuppression.ts:371`) onto the existing Postgres store, then delete `src/firebase.ts`, `firebase-applet-config.json`, `firestore.rules`, and the `firebase` + `@firebase/eslint-plugin-security-rules` deps; document in an ADR. **Keep Firestore:** document the keep decision (project/env, cost owner) — and regardless, delete the dead `auth`/`getAuth` export at `src/firebase.ts:2, 24` (zero consumers).

### Item 10 — PNG share payload (NOT FIXED, owner decision needed)
- **Fix:** If the Web Share + deep-link flow (`/?t=<cardId>`) makes the PNG path redundant, remove `html2canvas`, `qrcode`, `@types/qrcode` from `package.json`, delete the PNG path in `src/utils/share.ts` (`:67-69`, `:211`), and update the two menu importers (`src/components/CardMoreMenu.tsx`, `src/components/CardOverflowMenu.tsx`); verify build + suite green. If consciously kept (e.g. desktop download), record the rationale in an ADR so the item closes as decided.

### Item 11 — Duplicate menu components (NOT FIXED)
- **Fix:** Delete `src/components/CardOverflowMenu.tsx` — it is now production-orphaned (only test references at `tests/feedAuditGate.test.ts:574` and `tests/focusContainment.test.ts:131-132`). Update those two tests accordingly and confirm the suite is green. If its focus-containment behavior (overlay keeps and returns focus) is wanted in the survivor, port it into `CardMoreMenu.tsx` first. Cheaper than the audit assumed — see the stale sub-claim note below.

### Item 12 — Operator surface trim (NOT FIXED, owner decision needed)
- **Fix:** Before public beta, make and record the choice (ADR or PRODUCT.md Operating Context). **Conscious deferral:** document that the operator surface stays as-is through beta with a named revisit trigger (e.g. first external contributor or beta launch). **Actually trim:** consolidate env knobs (group `FF_*` flags under one umbrella, drop per-source kill switches behind a single media flag), prune `.env.example` (currently 155 lines) to match, and give the review queues the smallest viable read-only view (or remove them if unused).

## Stale-doc notes (no item carried a STALE DOC verdict; these were found during verification)

- **Item 11:** the audit's sub-claim "both live and both imported" (`docs/AUDIT_REPORT.md` §3 F9) is stale at `9e77585` — CardOverflowMenu.tsx has zero production importers. The report is a point-in-time synthesis at `98b5e26`, so its text was left unaltered; the correction is recorded here and in card t_24fb3973.
- **Item 1:** `PRODUCT.md:22`'s "no metric-definition version" sentence is stale (a version now exists). Flagged as an outstanding fix above rather than edited here, since this pass is limited to audit-documentation corrections.

## Where the detail lives

Full evidence for every verdict (file:line citations, criterion-by-criterion breakdowns, recommended fixes) is in the twelve finding cards on the kanban board, listed in the coverage check above. The per-item claims and Done-properly criteria are in `docs/AUDIT-CHECKLIST.md`; the original audit narrative is in `docs/AUDIT_REPORT.md`.