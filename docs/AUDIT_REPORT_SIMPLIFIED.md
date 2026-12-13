# Riffle Audit — Action List (Simplified)

**Date:** 2026-12-11 · Derived from AUDIT_REPORT.md (t_42f60553, audited at commit 98b5e26).
**Status update 2026-12-11 (night):** All five fixes are on main. #4 landed earlier as `5ff33df`; #1, #2, #3, #5 landed together as squash commit `9e77585` — pushed to origin, verified at land: full suite 874 run / 0 fail. De-scope items #6–#10: owner decisions recorded 2026-12-11 (see "Owner decisions" below the de-scope table); **all four executable decisions have since been carried out, and DC3 (table row 8 / checklist item 10) is a conscious KEEP — see the per-row outcomes and the status-sync note under the de-scope table.**
**IDs in brackets** trace back to the full report ([QW#], [SD#], [DC#] = recommendations; [F#] = audit finding; [A#] = open assumption).

---

## 1. Things to Fix

| # | Fix | Why | Source | Status (verified 2026-12-11) |
|---|-----|-----|--------|------------------------------|
| 1 | **Make funnel telemetry trustworthy.** Align deckCompleted/deckOpened semantics (currently 624 completions vs 99 opens), reconcile the shareLandingDeepRate anomaly, add metric versioning. | The north-star metric (DCR) is currently unmeasurable; everything else depends on this. | [QW1] ← [F4, F12] | ✅ Done (on main, 9e77585). Metric versioning + era-mix flag live (`metricsVersion: 2` observed); shareLandingDeepRate split into read-through vs deliberate depth; root cause of 624-vs-99 documented (DECK_OPENED was dead code until e02s02 + cumulative rollups). Full completion-under-open nesting deferred — needs owner decision (re-architect or destructive reset). 7 test arms pass. AUDIT-RESULTS labels this PARTIAL — the deferred semantics alignment is the outstanding half (see AUDIT_REPORT.md §5 status summary, 2026-12-13). |
| 2 | **Lock the unauthenticated internal GET endpoints** behind the same ADMIN_API_KEY gate the POST side already uses. | 545KB of internal content is publicly readable today; the fix is the gate that already exists. | [QW2] ← [F3] | ✅ Done (on main, 9e77585) + live-probe verified: 5 endpoints → 401 no key / 401 wrong key / 200 correct key; fail-closed (503) if key unset. `/api/reported-media` deliberately stays public — clients fetch it at boot and browsers can't hold the admin key; payload is key identifiers only. Pinned by test. |
| 3 | **Get the test suite green** — 27/814 tests fail on one harness-level failure mode ("axe global absent after navigation"). Then add minimal component-test coverage for feed/deck surfaces. | Repo rule forbids proceeding on red; with no component tests, UI regressions are unguarded. | [QW3] ← [F1, F11] | ✅ Done (on main, 9e77585), independently re-verified: full suite 874 run / 0 fail / 4 skip (was 814/27 fail at audit). New render-level coverage for deck surfaces (hook copy, takeaway heading, sourcing + save affordances). Typecheck clean; lint 0 errors. Harness failure was not root-caused in code — suite green now; if the "axe global absent" signature recurs, treat as environmental (known CDP port collision). **2026-12-12 update:** signature recurred in a fresh worktree and was root-caused — a worktree with empty `node_modules` loses the axe source (`scripts/a11y-audit.sh` resolves it under the checkout root; remedy: symlink `node_modules`/`.env` from the primary — full evidence in AUDIT_REPORT.md A2). The last coverage gap (StatementTwistCard render test — AUDIT-RESULTS item 4 PARTIAL) closed at `b2b865a`, mutation-checked; suite 877 run / 873 pass / 0 fail / 4 skip. QW3 fully resolved. |
| 4 | **Diagnose and repair media gap-fill** — 0 of 30 attempted slots filled, demand queue growing (258→264 in one hour). Root cause unknown. | Every unserved media request accumulates; the content bet can't convert on an empty pool. | [F2, SD2] | ✅ Done (already on main). Root cause found: attempt history lost via last-writer-wins clobber + restarts dropping cooling slots (4-attempt cap never engaged), plus 4 dead adapters (100%-error / 0%-hit) burning every fan-out. Fix: merge-on-write persistence + lossless restore; loc/europeana/archive/smithsonian disabled (still registered, one-line re-enable). TDD tests green. Fill-rate impact only observable on the deployed instance over time. |
| 5 | Fix save-before-handshake round-trip ordering and check whether media-failure reporting is noisy (2 silent failures during ordinary browsing). | Low severity; works via retry. | [F10] | ✅ Done (on main, 9e77585). Handshake-first bookmark mirroring with bounded 401 retry, never silent; all three App.tsx paths routed through it; 4-arm test passes. Media-failure noise investigated → documented negative result (failures were definitive, already handled correctly). |

### De-scope / cut (complexity that serves no vision goal)

| # | Cut | Source | Status (verified 2026-12-11; outcomes synced 2026-12-13) |
|---|-----|--------|------------------------------|
| 6 | Consolidate to **one content pipeline** — retire or consciously repair the idle Python `riffle-pipeline/` (empty publish dir, loop never runs). | [DC1] ← [F5] | ✅ **Decision REPAIR executed 2026-12-13** (card t_ed7f0eba) — pipeline restored (stale-path venv relinked), loop observed over 6 passes, first deck ever published; two planner defects fixed at `3eded52` + `9b5bdab`, status recorded `c80b482`. Detail: AUDIT-RESULTS item 8. |
| 7 | Remove the **dead Firebase Auth layer** (`src/firebase.ts`, firebase config, firestore rules); decide the Firestore blocklist's fate. | [DC2] ← [F6] | ✅ **Decision MIGRATE executed 2026-12-12** (`77e444b`, card t_10684efd) — blocklist moved to Postgres (`reported_media`, `drizzle/0003`) and the whole Firebase layer retired; recorded in ADR-0008. The Firebase *project* itself still exists on Google's side (owner action, out of repo scope). Detail: AUDIT-RESULTS item 9. |
| 8 | Cut the **heavy PNG share payload** (html2canvas + qrcode); Web Share + deep link already works. | [DC3] | 📋 **Decision: KEEP** (2026-12-11) — conscious keep; **no implementation expected or made** (both deps verified still present and still used at `main` @ `5ae5aa3`). The recorded rationale the item asks for is still owed at closure. Detail: AUDIT-RESULTS item 10. |
| 9 | Merge the two **duplicate menu components** (CardMoreMenu + CardOverflowMenu) into one. | [DC4] ← [F9] | ✅ **Decision DELETE executed 2026-12-12** (`b071f33`, card t_b45630c2) — `CardOverflowMenu.tsx` deleted (288 lines, zero production importers), its two test references updated; `CardMoreMenu` is the sole survivor. Focus-containment deliberately **not** ported (owner scoped delete + test update only). Detail: AUDIT-RESULTS item 11. |
| 10 | Trim the **operator surface** until public beta: ~20 env knobs, admin API with no consumer/UI. | [DC5] | ✅ **Decision TRIM & PRUNE executed 2026-12-13** (`5ae5aa3`, card t_b1844611, owner-approved Option A +b) — five zero-consumer endpoints, two dead `.env.example` entries and one dead browser caller removed; the four read-only status views kept as a documented beta-ops surface (revisit at beta launch). **Env-knob consolidation not taken** — ~17 consumed-but-undocumented knobs remain (separate growth story). Detail: AUDIT-RESULTS item 12. |

### Owner decisions — de-scope items (recorded 2026-12-11)

The owner decided all five de-scope items. **Status as of 2026-12-13 (card t_5f11d6f7): four are executed — checklist items 8, 9, 11 and 12 — and item 10 is a conscious KEEP with its rationale still owed at closure. See the per-row outcomes above and `docs/AUDIT-RESULTS.md` for the commits. This record is not an instruction to auto-implement anything further.** Checklist numbers refer to `docs/AUDIT-CHECKLIST.md` (items 8–12 = rows 6–10 above = full report §5.3 DC1–DC5).

| Checklist item | Row | Decision | Scope as decided |
|---|---|---|---|
| 8 (DC1) | 6 | **REPAIR** the Python pipeline | Restore it and get the loop actually running: restore `.venv` (uv sync), run the loop, verify non-empty publish output, document the running configuration. Not retire. |
| 9 (DC2) | 7 | **MIGRATE** the Firestore blocklist to Postgres | Move the blocklist (write/fetch/subscribe) onto the existing Postgres store, then delete the dead Firebase Auth layer: `src/firebase.ts` (`getAuth` export), `firebase-applet-config.json`, `firestore.rules`, and the `firebase` + eslint-plugin deps. Document in an ADR. |
| 10 (DC3) | 8 | **KEEP** the PNG share payload | html2canvas + qrcode stay — conscious keep. Note: checklist item 10's Done-properly asks for a recorded rationale; document it when the item is closed. |
| 11 (DC4) | 9 | **DELETE** CardOverflowMenu + update tests | It is production-orphaned (only `tests/feedAuditGate.test.ts` and `tests/focusContainment.test.ts` reference it — the audit's "both live and both imported" is stale). Delete it, update those two tests, suite green. Port its focus-containment behavior into CardMoreMenu first only if wanted. |
| 12 (DC5) | 10 | **TRIM & PRUNE to what's in use** | Reduce the operator surface to actual usage: consolidate/remove env knobs, prune `.env.example` (155 lines) to in-use vars, keep admin endpoints only where there are real consumers. |

---

## 2. Gaps to Fill

| # | Gap | Vision says | Reality is |
|---|-----|-------------|-----------|
| 1 | **Depth conversion** — the product's whole reason to exist. | "Destination, not gateway"; DCR is the north star. | `deeperRelatedTopic: 0`, `deeperShared: 0` lifetime events; DCR ~0% in current window. |
| 2 | **Content supply** — "endless-feeling" feed. | ≥~1,000 launch-ready topics. | 130-card live pool; terminal wait-states observed; gap-fill yields nothing. |
| 3 | **First-visit discovery.** | ≥40% of first-time visitors open a deck on first topic. | Observed 5.8% — 7× short; hypothesis unmet. |
| 4 | **Media sourcing/attribution visibility.** | Every card credits where it came from. | UI exists but gap-fill is broken (0/30); only 2 silent failure reports surfaced. |
| 5 | **Accessibility verification.** | WCAG 2.2 AA as a decision, not a claim. | Gate suite fails wholesale; no component tests → unverifiable. |
| 6 | **User research.** | Personas: 10-minute-break scroller, one-handed on a phone. | Zero recorded user feedback; all persona claims unvalidated. [A9] |
| 7 | **Offline/commute** — unclaimed across the whole competitor cluster while commute is Riffle's named primary scene. | Commute-first. | No offline capability; competitors offer none (or saved articles only). |
| 8 | **Success targets.** | 40% hypothesis only. | No numeric beta-success target defined anywhere. [A6] |

---

## 3. Feature Recommendations

Ranked by impact; all trace to the competitive wedge (narrative curation + visible sourcing is uncontested territory).

| # | Feature | Category | Impact / Effort |
|---|---------|----------|-----------------|
| 1 | **Depth trail** — end-of-deck related-topic chain + dive-deeper as the primary post-deck CTA; re-measure DCR against the discovery hypothesis. Must follow Fix #1 to be measurable. [⚠A1] | Depth / conversion | H / M–H |
| 2 | **Sourcing wedge as product surface** — verbatim-provenance display, myth/disputed/content-note labels on every slide, per-asset attribution badges across all card types. No competitor does any of this. | Trust / sourcing | H / M–H |
| 3 | **Visible sourcing story now** — make existing attribution UI more visible + honest "curated deck" copy (curation framing, not starvation). | Positioning | H / S |
| 4 | **Offline-capable decks** — PWA caching of served decks for the commute scene. Unclaimed differentiator cluster-wide. | Platform | H / H |
| 5 | **Account-free return loop** — installable-PWA "deck of the day" / home-screen loop, no notifications per V1 non-goals — pending the owner decision below. [⚠A15] | Retention | H / M |
| 6 | **Grow servable topics** toward the ~1,000 promise via one pipeline (after Fix #4 and De-scope #6). Re-measure servable count first — it has drifted across measurements. [⚠A3, A10] | Content supply | H / H |

---

## Decisions Needed (block some of the above)

1. **What number defines beta success?** Undefined — blocks the success bar for the depth trail. [A6]
2. **Notifications: keep the V1 no-notifications non-goal?** A competitor ships a calm daily-notification loop that works; the non-goal should be a conscious choice. [A15, Feature #5]
3. ~~**Python pipeline: retire or repair?**~~ **RESOLVED 2026-12-11: repair** (see Owner decisions above the de-scope table). [A4, De-scope #6]
4. **Is the competitor set right?** A/B/C were a fallback construct (repo names no competitors); re-run if you have real rivals in mind. [A14]

---

*Status verified 2026-12-11 (night): fixes #1–#5 landed on main — `9e77585` (squash of the verified branch, suite 874/0 at land) + `5ff33df` (gap-fill) — and pushed to origin (`origin/main` = `9e77585`, read back after push). Verification method: code review, targeted tests, full suite re-run, live endpoint probes on an isolated dev server.*