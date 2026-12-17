# e12 handoff briefs — topic-selection personalization

**Staged:** 2026-12-16 by riffle-ops (Hermes) · **Owner approval:** "go with recommendations" (2026-12-16) — all decisions D1–D12 locked in `docs/onboarding-topic-selection-plan.md` §6.
**Division of labor:** pi (in Rex) implements everything — code, specs/ writes, commits, land flow. riffle-ops plans, stages briefs, verifies. These briefs go stale: **re-verify tree state, locks, and dependencies immediately before each launch.**

## Launch preconditions (check before every run)

1. `git status` — main clean of *tracked* modifications (untracked docs are fine; the tree often carries other agents' WIP — stage only your files).
2. No active pi session already running in Rex (conflict risk).
3. `specs/agent-locks.yaml` — no lock touching the story's area (as of 2026-12-16: locks are t_8005c6a8 video-repopulation, e03s03, e04s02 — none touch e12 areas).
4. Previous story in the chain landed and verified (see dependency order below).

## Run order

```
#0 docs land (ADR-0013 + PRODUCT.md + SCOPE + epic e12 + story specs)
   → e12s01 server filtering ─┐
   → e12s02 normalization     ├─ parallel after #0; s02 is data-only
   → e12s03 client prefs+wiring (needs s01 contract)
   → e12s04 picker UI (needs s03)
   → e12s05 edit/end-of-picks/drawer (needs s03, s04)
```

Ops note (not a story): filling `LOST_INGENUITY`/`CELESTIAL_ODDITIES` is an owner-triggered harvest run; e12s04's data-driven hiding self-heals when it lands.

---

## Brief #0 — docs land (run first)

**Goal:** land the decision record + epic scaffolding as a docs-only change. No code.

**Required reading:** `docs/onboarding-topic-selection-plan.md` (full, rev 2), `docs/hermes/2026-12-16/01-serving-set-measurement.md`, `docs/hermes/2026-12-16/02-adr-0013-draft.md`, `specs/adr/ADR-0012-alternate-reality-games.md` (newest ADR — format), `references/adr-template.md`.

**Tasks:**
1. Finalize `docs/hermes/2026-12-16/02-adr-0013-draft.md` → `specs/adr/ADR-0013-topic-selection-personalization.md` in house format; re-verify every `file:line` claim at the landing commit; keep verified vs inherited figures separated (the "~130 pool" figure is inherited/superseded — never state it as policy).
2. `PRODUCT.md` principle-2 amendment: minimal edit in existing style, citing ADR-0013 inline where the corrected fact lives. Intent: a skippable, once-per-device onboarding overlay with suppressed feed fetch is accepted friction; the feed is not fetched/rendered while an overlay is open.
3. Grep `docs/` for "58 discovery categories" / "58 categories"; correct derived docs to 59 (ADR-0012) in the same commit.
4. `specs/SCOPE_LATEST.yaml` bump per house convention (check `git log --oneline -- specs/SCOPE_LATEST.yaml` for the pattern).
5. Create epic `specs/epics/e12-topic-selection-personalization/` mirroring the nearest archived epic's structure (e.g. `specs/epics/archive/e11-media-video-policy/`), with story specs **e12s01–e12s05** per plan §8: title, scope, dependencies, acceptance criteria (cite plan §-sections), verify commands.
6. Gates: `./scripts/validate-specs-yaml.sh` && `./scripts/golden-g12-status-consistency.sh` (the only two that work here — vendored `bp-yaml-set.sh`/other validators are broken; edit YAML directly, minimal edits in existing style).
7. Land: dedicated branch (docs-only diff; check `git branch -a` for a docs/* precedent, else `chore/e12-docs-landing`), conventional commits, repo land flow (`scripts/land-branch.sh`), CI green before merge.

**Acceptance:** ADR-0013 in `specs/adr/`; PRODUCT.md amendment cites it; epic + 5 story specs validate; both gates pass; nothing else staged.

**Stop conditions:** house-format conflict you can't resolve → stop + report; a new lock appears on e12 areas → stop; `golden-g12` fails on pre-existing state → report, don't fix unrelated.

**Output:** branch, commit SHAs, gate output, CI run link.

---

## Brief e12s01 — server feed filtering

**Depends on:** #0 landed. **Scope (plan §5.2, §5.7):** `topicFilter?: { groups: NarrativeGroup[]; categories?: Partial<Record<NarrativeGroup, string[]>> }` on `FeedRequest` (`server/types.ts`); filter before scoring in the serving path (`server.ts` /api/feed → `server/feedEngine.ts` / `server/servingIndex.ts`); group match on `metadata.narrativeGroup`; refined picks match the effective parent category (same `parentCategory ?? tags[1] ?? tags[0]` fallback as `archiveStubCard()`) against canonical names only; D4 bypass (deep-link/share-pin always render; Today's Topic respects filter; `?topic=` clicks not enforced); cadence relaxation for filtered feeds (Row 0 keys off served cards; exhaustion replaces Row-0 re-entry); cache/batch keys include a topicFilter fingerprint; exhaustion end-state data for e12s05.

**Required reading:** plan §5.2/§5.7; measurement report; `server.ts` /api/feed route; `server/feedEngine.ts`; `server/servingIndex.ts`; `server/types.ts`.

**Acceptance:** filtered requests return only matching cards (tests: group-level, refined, bypass ×3, cache-key isolation, stale-filter response impossible); unfiltered behavior byte-identical to today; `npm run typecheck && npm run lint && npm run test` green.

**Stop conditions:** do not touch `evaluateArchiveServability` or ranking/scoring; do not normalize data here (that's e12s02).

---

## Brief e12s02 — parentCategory normalization (data story, parallel-safe)

**Depends on:** #0 landed (can run parallel to e12s01). **Scope (plan §5.1 rules + measurement appendix):** promote the serving-set measurement to a repo script (npm-run, dry-run-first pattern per `scripts/videoCapPurge.ts` precedent); mechanical repairs — prefix re-add (`Historical mysteries` → `Category:Historical mysteries`, `Archaeological mysteries`, `Cryptids`, `Obsolete scientific theories` variants), source-marker parents (`Wikipedia DYK` ×179 etc. → no topic affinity, group-level only), bare group names → unrefined; **proposed editorial mapping table** for owner approval covering `Category:Pseudoscience` ×196, `Category:Impostors` ×27 cross-group (canonical home CRIME_AND_DECEPTION), ARG names ×4 → `Category:Alternate reality games`, article-title parents (~20 singletons → drop or map); archive backfill only after approval; before/after re-measurement.

**Required reading:** measurement report (the appendix IS the worklist); `server/archiveStore.ts`; `archiveStubCard()` fallback in `server/servingIndex.ts`.

**Acceptance:** measurement script in repo; mechanical repairs applied + verified by re-measurement; editorial table presented to owner (STOP for approval before backfill); after backfill, canonical coverage report shows improvement; existing archive behaviors (share routes, topic pages) unaffected — tests green.

**Stop conditions:** **never run backfill without the owner-approved mapping table**; dry-run default; no writes to `data/` outside the approved backfill path.

---

## Brief e12s03 — client prefs store + feed wiring

**Depends on:** e12s01 contract. **Scope (plan §5.1, §5.3, §5.4):** `src/services/topicPrefs.ts` — localStorage `riffle:topic_prefs`, load/save/normalize (all-picked → unrefined; unknown names ignored; none-left → unrefined), monotonic `version`; `feedService` sends `topicFilter`; on prefs change: bump version, `AbortController` abort in-flight, discard stale responses by version; **suppress all `/api/feed` fetches and impression/seen-id logging while any overlay is open**; `FF_TOPIC_ONBOARDING` gate in `src/config/feedConfig.ts`; short-label map (D6) adjacent to `curationConfig.ts` conventions.

**Required reading:** plan §5.1/§5.3/§5.4; `src/services/feedService` (or equivalent); `src/services/visitMeta.ts` + `telemetryService.ts` (persistence + impression patterns); `src/config/feedConfig.ts`.

**Acceptance:** unit tests pin every staleness rule + the version race (stale response discarded, abort fires, no fetch while overlay open); no impressions logged for unseen cards; flag off ⇒ zero behavior change; typecheck/lint/test green.

**Stop conditions:** no UI (e12s04/05); no server changes; prefs shape stays wire-compatible with a future server table.

---

## Brief e12s04 — picker UI + onboarding integration

**Depends on:** e12s03. **Scope (plan §2.1, §2.2, §5.5, §5.10):** full-screen picker after Row-0 intro dismissal (deep links bypass); card states + target split — check circle is the sole select target (≥48px, toggles both directions), card body/REFINE opens the refine surface; refine panel/sheet/chips per breakpoint; runtime-derived counts (§2.6); **hide groups with 0 serving cards** (D11 — data-driven via the e12s02 measurement or a serving-count endpoint); SKIP → `{groups: []}` once-per-device flag; CONTINUE → save + close + first filtered fetch; telemetry `TOPIC_PICKER_SHOWN`, `TOPICS_SAVED`; AA contrast, `aria-pressed` chips, focus-trapped sheet.

**Required reading:** plan §2.1/§2.2/§5.5/§5.10; mockups `docs/assets/onboarding/onboarding-{desktop,tablet,mobile}.png` + `card-states.png`; `src/components/IntroCard.tsx` + `src/App.tsx` onboarding wiring; ADR-0006.

**Acceptance:** `impeccable detect` clean + headless screenshots at 375/768/1440; tests for state machine (select/deselect/refine/continue/skip) + empty-group hiding; no feed fetch or impression while open (pinned by test); never re-prompts after SKIP/CONTINUE.

**Stop conditions:** don't invent topic lists or labels — derive from `curationConfig.ts` + the D6 map; don't re-open the intro cadence question (ADR-0006 stands).

---

## Brief e12s05 — edit flow + end-of-picks + Saved drawer

**Depends on:** e12s03, e12s04. **Scope (plan §2.3, §2.4, §2.5, §5.6, §5.7):** editor screen ("Your topics", CANCEL + UNSAVED CHANGES indicator, APPLY · N TOPICS, per-card REFINE); top-chrome icon + Saved-drawer "YOUR TOPICS" section (sub-topic rows or "All N subtopics", EDIT TOPICS, "Your feed only shows these topics." note) both → editor; end-of-picks screen — "That's the end of your picks", **ADD A TOPIC chips only for unselected groups with ≥1 serving card** (today that excludes LOST_INGENUITY/CELESTIAL_ODDITIES), EDIT TOPICS, BROADEN YOUR TOPICS →, SHOW EVERYTHING → `groups: []` + refetch; deselect-all-in-editor ≡ show everything; telemetry `FEED_PREFS_OPENED`, `FEED_EXHAUSTED_SHOWN`; APPLY/CANCEL run the §5.4 version/abort rules.

**Required reading:** plan §2.3–§2.5/§5.6/§5.7; mockups `mobile-edit-topics.png`, `mobile-end-of-picks.png`, `mobile-saved-drawer.png`; e12s03 prefs store; Saved drawer component.

**Acceptance:** screenshots at 375 (drawer/editor/end-of-picks); tests for APPLY/CANCEL/deselect-all/chip-eligibility (0-serving-card groups never get a chip); exhaustion screen replaces any bare empty state; typecheck/lint/test green.

**Stop conditions:** chips are data-driven only — no hardcoded group lists; don't touch ranking.

---

## Verification after each run (riffle-ops does this, not the worker)

- Re-run the story's verify commands on the landed commit; check CI green via `gh run watch` (authenticated path).
- Confirm the diff touches only in-scope files (stage discipline; tree carries other agents' WIP).
- Update `docs/onboarding-topic-selection-plan.md` §8 story table status + report to owner with branch/SHA/evidence.