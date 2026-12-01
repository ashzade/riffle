# AUDIT — e05s01 (accessibility gate tracer bullet)

**Range:** `65fd63e^..7fa1ccc` on `feat/e05s01-a11y-gate` — 6 commits, 22 files, +1017/−42
**Verdict:** PASS after one fix (see Red Flags)
**Date:** 2026-12-01

## Supply chain & security

- ✗→✓ `slopcheck` is not installed here (`command -v slopcheck` → nothing, no `node_modules/.bin` entry), so
  the new dependency could not be run through the intended tool. Deviation documented instead: `axe-core`
  is pinned to `4.14.1`, adds **one** package with **zero** transitive dependencies, is the Deque-maintained
  engine behind axe CLI/DevTools, and is dev-only — `npm run build` leaves it out of `dist/` and
  `npm run deploy:check` still passes.
- ✓ No secrets in the diff. The three regex hits for `any` were `node.any` (axe's `CheckResult.any` array)
  and the English word in two prose files.
- ✓ Injection spot-check. Nothing operator-supplied is interpolated into evaluated source: paths and URLs
  arrive through `process.env`, the selector reaches the page via `JSON.stringify`, and the rule bucket via
  one `window.__A11Y_RULES__` assignment. The gate refuses to run when `BASE_URL` does not answer, which is
  the misconfiguration case that would otherwise report a clean page over a dead app.

## Scope

- ✓ Limited to the story plus what it forced: `package.json` (one devDependency, one script), the gate, the
  driver, the page script, three fixtures, the test file, and the ledger rows G-12 demands.
- ✓ Discovered defects handled per rule, not waved away. `scripts/record-cycle-time.sh` destroying 26 comment
  lines is filed as BUG-2026-12-01T15-00-00Z with a workaround; the gate's inability to grade live contrast is
  filed as BUG-2026-12-01T15-40-00Z and named as a blocker for e05s02's baseline.
- ✓ Boy Scout applied to files opened to fix a failure — `e05s01-tasks.yaml` task 2 no longer instructs the
  reader to write `runOnly { type: 'rule' }`, which axe 4.14.1 rejects.

## Types and safety

- ✓ No `any`, no `@ts-ignore`, no `eslint-disable`, no `as unknown as` in the diff (greps above).

## Test coverage

- ✓ Every new arm is reached behaviourally, not structurally: exit 0 (clean fixture), exit 2 (AA violation),
  exit 1 (missing instrument), and viewport presence/absence.
- ✓ Falsifiable, proven twice. Tests 5–6 were written after green, so each was mutation-checked: dropping
  `1280x800` from the viewport default turns test 5 red; rewording the absence line turns test 6 red.
- ✓ Tests drive the gate as a user does — spawn the script, read stdout and the exit code — not its internals.

## Style

- ✗→✓ `scan_viewport()` was 118 lines against this repo's 30-line house maximum (feed-audit.sh). Fixed in
  `7fa1ccc`: the program moved to `scripts/lib/a11y-audit-run.mjs`, longest function now 19 lines, gate script
  210 → 106 lines. 6/6 gate tests and 532/532 suite pass after the move.
- ✓ Comments explain why (injected after navigation because `window.axe` does not survive `Page.navigate`;
  incomplete is reported but never counted because folding it into either bucket would misstate the verdict).
- ✓ Names are specific and unique: `scan_viewport` and `a11y-axe-page` each appear in one file.

## Refactoring smells named

- **Duplicated Code** — `a11y-audit.sh` and `feed-audit.sh` are both CDP harnesses. Measured, not assumed:
  only ~20 of 200 comparable lines are shared (`diff | grep -c '^[<>]'` → 360/400). The overlap is the
  browser-discovery preamble, which deliberately inherits feed-audit's hard-won fixes (one browser per run,
  preflight curl, kill-on-EXIT). Extracting it now would move two self-tested gates at once for ~20 lines;
  that is e05s02's hardening pass, not this tracer.
- **Primitive Obsession** — viewport specs travel as `"390x844"` strings split on `x`. Kept because it is the
  shape `launchHeadlessChrome` and `A11Y_AUDIT_VIEWPORTS` already take, and adding a type would buy nothing
  at this boundary.

## Red Flags — rationalizations caught during this audit

1. *"118 lines is fine because it is a heredoc, not a function."* It is inside a function, and the reason it
   is long is that embedding a program in a shell string makes splitting awkward. That is an argument for the
   module, not against the rule. This was the one item I tried to talk myself out of.
2. *"slopcheck is unavailable, so supply chain can be marked ✓."* It is marked ✗→✓ with the substitute
   evidence stated, not silently passed.
3. *"The duplication with feed-audit.sh is trivial, skip measuring."* I measured it before deciding, and the
   measurement is in the report so the next reader can re-check the claim.

## Verification evidence

| Gate | Result |
|------|--------|
| `npm test` | 536 tests, 532 pass, 0 fail, 4 skip, 0 cancelled |
| `npm run deploy:check` | ok — 96 files in the server graph, all reachable |
| `scripts/golden-g12-status-consistency.sh` | PASS (was FAIL before the story was recorded) |
| `scripts/run-golden-suite.sh` | 37/74 pass, 37 skipped, verdict PASS |
| `bash -n scripts/a11y-audit.sh`, `node --check` driver | clean |
| Live run against `npm run dev` | exit 2; found `meta-viewport` and `scrollable-region-focusable`; filed as BUG-2026-12-01T15-40-00Z because contrast came back `incomplete` |

## Handoff

READY → next: land. `request-review` is **not runnable on this harness** for a documented reason: children
inherit the parent model (`PI_PROVIDER=ollama`, local Qwen build that never emits a final turn) and detached
children are denied by pi-sessions' `confirm.` UI prompt — see `specs/verifications/REVIEW-2026-11-30-closeout-dual-blind.md`.
The live-app run stands in as the external check on behaviour; the second opinion is recorded as unavailable
rather than pretending it ran.
