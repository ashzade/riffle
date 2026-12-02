# Story e05.1 — The accessibility gate measures the rendered feed and can be proven red

**type:** dev
**risk:** P2
**context:** ops
**bcps:** 2
**spec:** `e05s01-accessibility-gate-tracer.md`
**tasks:** `e05s01-tasks.yaml`
**epic:** e05 · **delta:** ADDED · **depends_on:** none

## 1. Business narrative

ADR-0001 commits the reader surface to WCAG 2.2 AA and then lists eleven obligations it does not
meet. Nothing enforces any of them. `scripts/feed-audit.sh` runs a real browser against the served
feed and exits non-zero on findings, but it counts impeccable legibility and page-ground rules — it
evaluates no WCAG success criterion (`scripts/feed-audit.sh:209` names that as intentional:
"Accessibility is *not* judged here"). So an accessibility regression cannot turn anything red, and
e06-e09 will be argued about instead of measured. That is why `SCOPE_LATEST.yaml` puts this epic
first: every other obligation is graded against this gate.

This story is the gate itself, not its CI wiring or its baseline. It is worth shipping alone because
the four remaining epics are blocked on having *a number to disagree with*: e06s01 cannot say a
contrast fix worked until something measures contrast, and today no measurement exists.

The epic's own constraints say the bar must be the rendered page, not the source literal, because
opacity and blend move the effective ground. Planning proved that constraint is not pedantry: the
flagship case was recorded at 2.97:1 (ADR) and 2.98:1 (e06 capsule) by hex arithmetic over a
`bg-white/75` ground, and the actual rendered value is **3.02:1** over opaque `bg-white` —
`bg-white/75` appears only in `IntroCard.tsx:138,306`. The two hand computations also disagreed
about whether the case fails the 3:1 large-text floor; only the hand-computed figures fail it. The
rendered measurement and axe agree to the hundredth, so a rendered-page gate is the only instrument
that can settle the dispute.

## 5. Solution and main flow

Add a second audit beside the first, reusing its transport.

1. `axe-core@4.14.1` as a **devDependency**. Verified at planning: `npm view axe-core@4.14.1
   dependencies` is empty, so it adds no transitive closure, and `axe.min.js` is 653 KB. It must not
   enter the runtime bundle or `dependencies`.
2. `scripts/lib/a11y-axe-page.js` — the page-world script, loaded by path through the environment
   exactly like `FEED_AUDIT_RESOLVER` (`scripts/feed-audit.sh:48-52`), so a path containing a quote
   cannot become evaluated source. It injects axe, runs `axe.run` restricted to
   `['wcag2a','wcag2aa','wcag22aa']`, and returns violations and incomplete separately.
3. `scripts/a11y-audit.sh` — the harness, mirroring `feed-audit.sh`'s shape: `launchHeadlessChrome`,
   `openPageTarget`, one page, one target, `EXIT_CODE=0|1|2`, `A11Y_AUDIT_*` env overrides.
4. **Two things planning found that a naive harness gets wrong, both of which produce a false green:**
   - `window.axe` does not survive `Page.navigate`. Inject *after* navigation and assert the global
     is present before running; a run that cannot see axe must exit 1, not 0.
   - axe grades contrast only for nodes it considers on screen. The flagship `SummaryCard` hint is
     neither violation nor incomplete while off-screen; scrolled into view it is a violation at
     3.02:1. The gate scrolls each finding's target into view and re-runs before reporting.
5. Viewport matrix: **390x844** (shipped mobile, `launchHeadlessChrome`'s default) and
   **1280x800 landscape** (the only size where the flagship hint exists in the DOM at all —
   `isWide` is `width >= 1200 || (width >= 768 && width >= height)`, `useLayoutMode.ts:17-18`).
   One page and one target *per viewport*, sequentially; two open tabs is what made `feed-audit.sh`
   exit 1 with a harness error that looked like a verdict.

Measured at planning against a seeded `tsx server.ts` on `/feed`, which is what the first run must
reproduce:

| viewport | violations | incomplete | relevant passes |
|---|---|---|---|
| 390x844 | 1 — `meta-viewport` (SC 1.4.4) | 9 — `color-contrast` on gradient grounds | `color-contrast`:5, `target-size`:37 |
| 1280x800, deck advanced, hint scrolled in | 2 — `color-contrast` 3.02:1 on `.text-[#5B6B61]/70`, `meta-viewport` | 1 | `color-contrast`:23, `target-size`:52 |

## 6. Constraints and alternative flows

- **The gate must target a server that serves content.** `vite preview` has no `/api/*`, so `/feed`
  renders a permanent "Shuffling new stories" shell; a scan of it finds nothing to criticise and
  reports a clean pass. `scripts/run-post-deploy-smoke.sh:21-23` boots `tsx server.ts` with a seeded
  `DATA_DIR` (Vite proxies `/api` to `:3000`), and this gate follows it. A fixture page is fine for
  the red/green pair; it is not a substitute for the served route.
- **`incomplete` is not a pass and not a violation.** The nine gradient `incomplete`s are the ADR's
  point about grounds axe cannot resolve. The harness reports them and exits 2 only on violations;
  `incomplete` counts go to the baseline for a human to read. Treating them as violations would
  make the gate red for reasons no tool can settle; treating them as passes would hide the exact
  translucent cases the epic exists to catch.
- **Exit 1 means the harness broke, never "clean".** Same contract as `feed-audit.sh`.
- Alternative considered: extending `feed-audit.sh` instead of adding a second script. Rejected —
  `:209` deliberately states it judges no WCAG criterion, and its battery
  (`scripts/feed-audit-mutation-battery.py`) and baseline are legibility-shaped. Merging two verdict
  contracts into one script would blur which gate failed.

## Requirements

#### ADDED: WCAG 2.2 AA is evaluated on the rendered reader surface
**Before:** zero WCAG criteria are machine-evaluated anywhere; `feed-audit.sh:209` says so explicitly.
**After:** `npm run a11y:audit` injects axe-core into the served feed at 390x844 and 1280x800, runs
the AA-tagged rule set, scrolls each finding into view and re-grades, and exits 0 clean / 1 harness
failure / 2 findings present.

#### ADDED: The gate's verdict is falsifiable
**Before:** no control proves an accessibility check can fail.
**After:** a fixture carrying a known AA violation exits 2 and a clean fixture exits 0, both through
the same `fixtureServer` helper that pins `feed-audit.sh`'s contract at `tests/feedAuditGate.test.ts:219`
and `:234`.

## 17. Acceptance Criteria

```gherkin
Scenario: A page with a known AA violation comes back red  [FAILS — no accessibility gate exists]
  Given a fixture page whose text fails AA contrast
  When npm run a11y:audit scans it
  Then the exit code is 2
  And the reported rule is color-contrast with the measured ratio

Scenario: A clean page comes back green, not broken
  Given a control fixture with nothing to criticise
  When npm run a11y:audit scans it
  Then the exit code is 0
  And the output says clean in the words the contract uses

Scenario: A gate that lost axe reports failure, not a pass
  Given the axe global is absent after navigation
  When the harness runs
  Then the exit code is 1
  And it does not report a clean page

Scenario: The flagship hint is graded even though it is below the fold
  Given the served feed at 1280x800 with a deck advanced to its summary slide
  When the gate scrolls the keyboard-hint node into view and grades it
  Then color-contrast is reported as a violation for .text-[#5B6B61]/70
  And the reported ratio is within 0.05 of 3.02

Scenario: The mobile viewport does not stand in for the wide one
  Given the served feed at 390x844
  When the gate reports coverage
  Then it records that the wide-only hint was not present at this viewport
  And it does not claim the flagship case was graded there
```

## Implementation Steps

1. **Task 1 — add the dependency.** `axe-core@4.14.1` in `devDependencies` only. Verify:
   `node -e "const p=require('./package.json');if(p.dependencies&&p.dependencies['axe-core'])process.exit(1);if(!p.devDependencies['axe-core'])process.exit(1)"`
2. **Task 2 — the page-world script.** `scripts/lib/a11y-axe-page.js`, AA-tagged `runOnly`,
   violations and incomplete kept separate, path passed via `A11Y_AUDIT_RESOLVER`.
3. **Task 3 — the harness.** `scripts/a11y-audit.sh` with the 0/1/2 contract, inject-after-navigate,
   on-screen re-grading, and the two-viewport matrix run sequentially.
4. **Task 4 — the red/green pair.** `tests/a11yGate.test.ts` with a dirty and a clean fixture
   through `fixtureServer`, asserting 2 and 0 respectively, plus the axe-absent case asserting 1.
   Verify: `DATA_DIR=/tmp/riffle-test-a11y LOG_DIR=/tmp/riffle-test-a11y node --import tsx --test tests/a11yGate.test.ts`
   (`run-tests.sh` takes extra flags *before* its own `tests/*.test.ts` glob, so passing a file to it
   runs the whole suite; the house pattern for one file is a direct `node --test` call.)

## Verification Script

```bash
node -e "const d=require('./package.json').devDependencies;if(!d['axe-core'])process.exit(1)"
test -f scripts/lib/a11y-axe-page.js && test -x scripts/a11y-audit.sh
DATA_DIR=/tmp/riffle-test-a11y LOG_DIR=/tmp/riffle-test-a11y node --import tsx --test tests/a11yGate.test.ts
npm run a11y:audit; echo "gate exit=$?"   # expected 2 at HEAD, findings recorded in e05s02's baseline
```

Story-level gate: `DATA_DIR=/tmp/riffle-test-a11y LOG_DIR=/tmp/riffle-test-a11y node --import tsx --test tests/a11yGate.test.ts`

## Measurements

Filled during implementation, from runs of the code:

```
axe inject cost (ms)            30   (planning measurement; confirm)
axe AA run cost (ms)            70   (planning measurement; confirm)
violations @390x844              1   meta-viewport
incomplete @390x844              9   color-contrast on gradient grounds
violations @1280x800 advanced    2   color-contrast 3.02:1, meta-viewport
flagship ratio measured       3.02   axe and pixel readback agree
```

## Out of scope

- Recording the baseline with owners, wiring CI, and the emptied-config battery — that is e05s02.
- Fixing any finding. This story ships a red gate; e06-e09 turn it green.
- The contrast oracle itself. Planning confirmed axe reports the flagship unaided once scrolled in,
  so the pixel-readback probe built during planning stays a planning artifact and does not ship.
- AAA rules, and any rule outside the three AA tag sets.

## Risks

- **A green that means "nothing was scanned."** Mitigation: the axe-present assertion, the clean
  fixture pair, and the per-viewport coverage line.
- **Real data drifts.** The feed is server-driven and the pool changes. Mitigation: the red/green
  pair runs on fixtures; the served-feed numbers are reported, not asserted exactly.
- **Runtime cost.** Mitigated by measurement: ~100 ms per viewport plus boot, inside the ~2-minute
  budget the existing audit already lives with.
