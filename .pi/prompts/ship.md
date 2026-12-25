---
description: Run the 5-phase Feature & Spec-Change Pipeline (AGENTS.md) starting at Phase 1, Gate 1
---

Run the full **Feature & Spec-Change Pipeline** from `AGENTS.md` for this request, starting at **Phase 1 (Gate 1)**. Do not skip phases.

Request: $ARGUMENTS

## Phase 1 — Spec Sync & Changelog (Gate 1)
- Read `specs/state.yaml`, relevant files in `specs/`, `PRODUCT.md`, and `DESIGN.md` (if present).
- Update the matching spec file(s) so requirements reflect the request, and append a dated entry under `## Changelog` at the bottom of each modified spec.
- Show a plain-English summary of the spec diff and **wait for approval** before creating a branch or planning code.

## Phase 2 — Plan & Architecture Audit (Gate 2)
- Follow the `bigpowers` `plan-work` methodology on a feature branch (never `main`).
- Run the read-only `agent_team` planning graph (`bp-plan-graph.json`: planner → architect critic) to generate and audit the implementation and test plan in `specs/`. If `PI_WEB_HOSTNAME` is set, run this critique pass in-parent and note why.
- Present the concise plan (including edge cases and regression tests) and **wait for approval** before writing code.

## Phase 3 — Implementation (develop-tdd)
- Implement the approved plan with minimal, DRY edits and named exports.
- Add or update unit/integration tests (`node:test` via `npm test`) covering new behavior and edge cases.

## Phase 4 — Code, UX & Regression Audit
- Run full Preflight: `npm run typecheck && npm run lint && npm test`.
- For any UI/component change: `npx impeccable detect` on modified UI files, an `impeccable` review (`audit` and `polish`), and the `bp-review-graph.json` review graph (`ui-design-critic` + architect critic).
- Run Playwright regression and accessibility checks (`npx playwright test`). Update visual snapshots only if the spec explicitly requested a layout/design change.

## Phase 5 — Live Browser Dog-Fooding & Land
- Start the dev server (`npm run dev` if not already running) and use `pi-playwright` to test the exact user flow at 390x844 (mobile-first) and on desktop — verifying primary behavior, fallback states, and zero console/network errors.
- Capture screenshots of the verified states, update `specs/state.yaml`, and land via `GIT_BIGPOWERS_LAND=1 bash scripts/land-branch.sh <branch> "<msg>"`.

Scope every run to ONE story (`eNNsNN`) at a time and stop after landing. Never proceed on red Preflight or red CI.
## Tiered gates (t_bde25321)

Phase 4/5 use tiers, not always the full preflight. `scripts/land-branch.sh`
auto-detects Fast/Standard from the diff vs the default branch; Release is
opt-in via `LAND_TIER=release`.

- **Fast** (`npm run check:fast`): only `*.css`, Tailwind/class strings, and
  copy/text in `src/**.tsx` — no `server/`, logic (`.ts`), hooks, stores,
  `src/db/`, config, or tests. Typecheck + eslint on changed files only.
- **Standard** (`npm run check:standard`): everything else — lint + typecheck + `npm test`.
- **Release** (`npm run check:release`): Standard + a11y audit + `deploy:check` + `build`.

When in doubt, go Standard. There is no Playwright dependency or
`npx playwright test` suite: browser verification is a pi-playwright/CDP
step (mobile `390x844` and desktop), not an automated test.
