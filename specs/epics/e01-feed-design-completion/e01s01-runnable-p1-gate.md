# Story e01.1 — Make the P1 gate runnable and record its baseline

**type:** fix
**risk:** P2
**context:** verification
**bcps:** 2
**spec:** `e01s01-runnable-p1-gate.md`
**tasks:** `e01s01-tasks.yaml`
**epic:** e01 · **delta:** MODIFIED · **depends_on:** none

## 1. Business narrative

`SCOPE_LATEST.yaml` gives this epic an exit criterion of *"impeccable audit on feed
routes reports zero open P1 findings"*. As written the criterion certifies nothing,
because nothing can evaluate it. Two independent failures:

1. `npx impeccable detect http://localhost:3000/` dies with `Navigation timeout of
   30000 ms exceeded`. URL mode waits for `networkidle`, which this SPA never reaches —
   the document serves in ~2 ms and all four boot endpoints answer in under 4 ms — and
   no flag widens the wait.
2. There is no browser on `PATH`. The tool says so explicitly: `No Chrome, Chromium,
   Edge, or Brave installation found.`

The file-only fallback is not a substitute for the live scan. It prints *"findings are
an undercount, not a clean bill of health"* and exits 0 whatever it finds, so a project
that trusts it is trusting a gate that passes by construction. That is the same class of
false green this capsule already caught in e02, where a test posted telemetry straight
into the server queue and passed while the client emitted nothing.

`scripts/feed-audit.sh` already exists and already solves both problems: it points the
detector at Playwright's cached Chromium through `IMPECCABLE_BROWSER` and attaches with
`--cdp`, which never navigates and so never waits for `networkidle`. It reports **7
primary findings and exits 2** today. What it lacks is a name in `package.json`
(`grep -c feed-audit package.json` → `0`), a recorded baseline, and a resolution for the
one finding that is a deliberate brand choice rather than a defect.

## 5. Solution and main flow

Make the gate discoverable, freeze what it measures, and settle the one finding that
should not be "fixed".

1. `npm run feed:audit` → `bash scripts/feed-audit.sh`.
2. The script finds a browser: `IMPECCABLE_BROWSER` if exported, else Playwright's
   cached Chromium under `~/Library/Caches/ms-playwright`, else `google-chrome`/
   `chromium`/`chromium-browser` from `PATH`.
3. It starts Chrome with `--remote-debugging-port`, loads the feed at a 390×844
   viewport, and scans the already-loaded page over CDP.
4. Exit code: `0` clean, `2` findings present, `1` harness failure. The contract lives
   in the script header and in this story.
5. The findings are written down once, in `specs/verifications/FEED_AUDIT_BASELINE.md`,
   each with rule, offending string and `file:line`, so later slices are checked against
   a number instead of a memory.
6. `cream-palette` — page background `rgb(247,245,238)` — is resolved by *authoring
   `DESIGN.md`* with the deliberate palette, or by an explicit ignore rule in
   `.impeccable/config.json`. Neither is a code change; both are records of intent.

## 6. Constraints and alternative flows

- `--no-config` is forbidden. It disables project config and ignores wholesale, which
  turns the gate back into the vacuous pass this story exists to remove.
- The dev server is a precondition, not part of the gate. A missing server must exit 1,
  never 0 — otherwise "could not measure" reads as "measured clean".
- `FEED_AUDIT_URL`, `FEED_AUDIT_CDP_PORT`, `FEED_AUDIT_WIDTH` and `FEED_AUDIT_HEIGHT`
  are already env-overridable; the story adds no new knobs.
- The baseline document is a work list, not a waiver. e01s02 and e01s03 close named rows
  in it.
- Alternative considered and rejected: adding Playwright as a dependency so the detector
  manages its own browser. `playwright-core` sits in `node_modules` at 1.65.1 but nothing
  declares it — not `package.json`, not `package-lock.json`, no parent — so a harness
  importing it would pass today and break on the next `npm ci`. e02s02's harness reaches
  the same browser through raw CDP for the same reason.

## Requirements

#### MODIFIED: The epic's P1 exit criterion is evaluable
**Before:** "impeccable audit on feed routes reports zero open P1 findings" cannot be
run: URL mode times out on `networkidle` and no browser is on `PATH`. The only mode that
runs exits 0 regardless of findings.
**After:** `npm run feed:audit` runs the detector against the loaded feed over CDP and
exits non-zero while findings remain, so the criterion is a measurement rather than an
aspiration.

#### ADDED: A recorded baseline with one row per finding
`specs/verifications/FEED_AUDIT_BASELINE.md` states the rule, the offending string and
the `file:line` for every finding the gate reports, and is the fixed reference the later
slices of this epic are checked against.

#### ADDED: The deliberate cream surface is declared, not silenced
`DESIGN.md` (absent today) carries the brand palette so `rgb(247,245,238)` is justified
to the detector, or `.impeccable/config.json` carries an explicit ignore. Measured:
documenting the palette does not clear the finding, so the ignore route was taken — and
it must be the **narrowest form the tool offers** (a value entry scoped by `files`, with
a `reason`), naming a record that exists. Either way the decision is written down and
`--no-config` is not used.

## 17. Acceptance Criteria

```gherkin
Scenario: The gate finds a browser on a machine with none in PATH  [FAILS — not wired into package.json]
  Given a clean checkout with no Chrome, Chromium, Edge or Brave on PATH
  When npm run feed:audit executes
  Then the script resolves a browser binary through IMPECCABLE_BROWSER or the Playwright cache
  And the run does not die with "No Chrome, Chromium, Edge, or Brave installation found."

Scenario: The gate reports the recorded findings rather than a count
  Given the current feed at a 390px viewport
  When npm run feed:audit executes
  Then the detector reports the rules and file:line recorded in FEED_AUDIT_BASELINE.md
  And the count is not asserted, because the served deck changes it (measured 4-6)
  And the process exits 2

Scenario: A missing dev server fails loudly
  Given nothing is listening on the feed URL
  When npm run feed:audit executes
  Then the process exits 1
  And it does not exit 0

Scenario: Cream is justified rather than ignored wholesale
  Given the page background is the deliberate brand surface
  Then DESIGN.md declares the palette, or .impeccable/config.json carries a named ignore rule
  And scripts/feed-audit.sh does not pass --no-config
```

## Implementation Steps

1. **Task 1 — wire the gate.** Add `scripts/feed-audit.sh` to `package.json` scripts as
   `feed:audit`. Keep the exit-code contract documented in the header (`0` clean, `2`
   findings, `1` harness failure). Verify:
   `grep -q 'feed-audit' package.json && test -f scripts/feed-audit.sh`.
2. **Task 2 — freeze the baseline.** Run the gate, capture output, and write
   `specs/verifications/FEED_AUDIT_BASELINE.md` with rule + string + `file:line` per
   finding. Verify: `test -f specs/verifications/FEED_AUDIT_BASELINE.md`.
3. **Task 3 — resolve cream honestly.** Author `DESIGN.md` with the deliberate palette,
   or add an explicit ignore rule to `.impeccable/config.json`. Verify:
   `test -f DESIGN.md || grep -qiE 'cream|ignoreRules' .impeccable/config.json`.

## Verification Script

```bash
npm run feed:audit; echo "exit=$?"          # 2 while findings remain; 1 if the harness broke
test -f specs/verifications/FEED_AUDIT_BASELINE.md
test -f DESIGN.md || grep -qiE 'cream|ignoreRules' .impeccable/config.json
! grep -q -- '--no-config' scripts/feed-audit.sh
```

Story-level gate:
`grep -q 'feed-audit' package.json && test -f specs/verifications/FEED_AUDIT_BASELINE.md`

## Measurements

Filled during implementation, from runs of the code, not at plan time:

```
findings before <n>
findings after <n>
```

Plan-time reference point: `bash scripts/feed-audit.sh` at plan time reported **7 primary
findings, exit 2** — the first measured run on this branch counted **5 counted + 2 advisory**, and the rules behind them are what the baseline now records, against a dev server on :3000 at a 390×844 viewport.

## Out of scope

- Fixing the findings themselves. That is e01s02 (legibility floor) and e01s03 (intro fan
  occlusion).
- Making `npx impeccable detect <url>` work. The `networkidle` wait belongs to the tool,
  not this repo; the CDP path is the supported route.
- A CI job for the gate. The feed needs a running server and a browser; wiring that into
  `.github/workflows/ci.yml` is e04 work, and pretending otherwise would add a job that
  can only pass vacuously.
- Adding Playwright as a project dependency.

## Risks

- **A gate that only passes on this machine.** The browser lookup walks a macOS Playwright
  cache path. Mitigation: the script already falls back to `PATH`, and acceptance requires
  a loud failure (exit 1) rather than silence when nothing is found.
- **Baseline rot.** The recorded finding list drifts as the feed changes. Mitigation: the
  document is generated from a run and each later slice re-runs the same command.
- **DESIGN.md drift.** Authoring the palette creates a second source of truth next to the
  Tailwind classes. Mitigation: state tokens only, and let the detector's own report catch
  divergence.
