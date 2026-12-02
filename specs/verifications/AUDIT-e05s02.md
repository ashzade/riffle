# AUDIT — e05s02 (audit-code, self-review before release)

**Date:** 2026-12-02
**Diff target:** `a7867a6..HEAD` on `fix/e05s02-contrast-pixel-oracle`
**Verifier:** the coding agent, per `audit-code`; `request-review` is not runnable under this harness
(see `specs/verifications/REVIEW-2026-11-30-closeout-dual-blind.md` — detached children deny the
`pi-sessions` confirmation, and the local model used previously never emits a final turn).

## Verdict

PASS, with two items fixed during the audit and one documented deviation.

## Supply chain & security

- ✓ No new dependencies. axe-core stays at the vendored 4.14.1 the record names.
- ✓ No secrets in the diff. Nothing operator-supplied is interpolated into evaluated source: paths and
  URLs reach the page driver through `process.env`, and `A11Y_AUDIT_RESOLVER` is loaded with
  `pathToFileURL(...).href` rather than spliced into a string. That was the pre-existing rule and the new
  module keeps it.
- ✓ The gate talks to a local CDP endpoint it launched itself, and refuses to grade inside a browser it
  did not launch (`assertPortFree`).

## Provenance

- ✓ New artefacts carry `story: e05s02` and cite the bug they close: `a11y-surface.mjs` names
  BUG-2026-12-01T16-15-00Z, the chip fix names BUG-2026-12-02T18-00-00Z, the baseline names both.

## CONVENTIONS.md & scope

- ✓ All planning output is under `specs/`; no docs in the project root.
- ✓ No `gh issue create`, no REST calls to `api.github.com`.
- ✓ Scope held to the gate, the two surfaces the gate measured, and the record. Working-tree edits that
  were already present and unrelated (`.pi/agents/*`, `AGENTS.md`, `bp-*.json`) were left unstaged and
  are not in any commit here.
- ✓ **Discovered defect, fixed rather than waived:** the muted-video chip at 1.50:1 was a reproducible
  gate finding on a surface this story did not own. It got a bug record and a fix in the same branch,
  because Always Green outranks scope-minimisation.

## Boy Scout

- ✓ `a11y-audit-run.mjs` went from one 101-line `main()` to orchestration plus named reporting functions;
  the pure half moved out. Comments explain why, and cite the bug each rule exists to prevent.
- ✓ No dead code left: `splitList` stayed where it is used, and the copy-anchor path replaced the class
  anchor rather than shadowing it.

## Types & safety

- ✓ No `any`, no `@ts-ignore`, no `eslint-disable`, no `as unknown as` in the diff.
- ✓ `npm run lint` — 0 errors, 49 warnings, all pre-existing and untouched by this branch.

## Test coverage

- ✓ 31 tests in the gate suite pass, 6 of them new pure-unit tests in `tests/a11ySurface.test.ts`.
- ✓ Every bug fix in the branch has a regression test that fails without it, and each test states which:
  the copy anchor, the driven phone column, the frozen animation frame, the stale baseline row, the
  viewport-scoped target, `nothing was driven`.
- ✓ Tests exercise the gate through its public contract — the exit code and the report text — not through
  internal helpers, except for the new pure module, whose whole point is that it has a public contract.
- ✓ `npm test` — 561 tests, 557 pass, 0 fail, 4 skipped.

## Smells named and dealt with

- **G30 / F3 (functions doing several things):** `main()` at 101 lines → split.
- **Testability blocked by placement:** four pure functions living in the page driver → extracted to
  `scripts/lib/a11y-surface.mjs`. The extraction found a real defect: `label@=selector` (a declaration
  that lost its viewport) was treated as unscoped and graded the surface at every size, the opposite of
  what the author asked. It is now rejected and pinned by a test.
- **Duplicated port allocation:** 27 gate runs packed at stride 1 overlapped a neighbour's still-draining
  Chromium, which made the suite flaky and — worse — would have been *correctly* refused by
  `assertPortFree`. Bases are spaced 4 apart now.
- **Primitive obsession (accepted deviation):** the report's facts travel as plain strings built by `+`
  concatenation rather than a structured row type. It stays because the report's contract *is* its text —
  operators and the baseline parser read it — and reshaping it would touch every assertion for no gain.

## Evidence

| Check | Result |
|---|---|
| `npm test` | 561 tests / 557 pass / 0 fail / 4 skipped |
| `npx tsx --test tests/a11yGate.test.ts tests/a11ySurface.test.ts` | 31 / 31 |
| `npm run typecheck` | 0 errors |
| `npm run lint` | 0 errors, 49 pre-existing warnings |
| `bash scripts/a11y-audit.sh` | exit 0 — `390x844 — mobile-summary on screen`, `1280x800 — flagship-hint on screen`, `no unwaived findings across 2 viewport(s)` |

## Handoff

READY → release. `request-review` is skipped with the reason above, not skipped silently.
