# BUG-2026-12-02T16-40-00Z — the audit wrapper checked every precondition except the browser it launches

**Date:** 2026-12-02
**Severity:** medium
**Priority:** P2
**Scope:** `scripts/a11y-audit.sh`, `scripts/lib/headless-browser.mjs`
**Status:** fixed — the wrapper verifies the harness entry point before scanning, and declares the harness path once
**Fixed:** 2026-12-02
**Story:** e05s01 (archived capsule, surfaced while repairing the golden suite)
**Anchors:** `tests/a11yGate.test.ts` "the gate is wired up and keeps the 0/1/2 contract distinct"

## Symptom

`e05s01#3`'s `verify:` — `test -x scripts/a11y-audit.sh && grep -q launchHeadlessChrome
scripts/a11y-audit.sh && grep -q 'EXIT_CODE=2' scripts/a11y-audit.sh` — fails. It is red on `main`
too; it was simply never reached, because story-verify's four browser directives were being killed at
the 120s budget (BUG-2026-12-02T16-31-00Z) and the suite stopped at the first FAIL. Fixing the budget
unmasked it.

## Cause

Two things, one of them a real gap.

The directive's proxy predates `8c091e2`, which moved the launch out of the wrapper into the shared
harness. The wrapper still reuses the harness — it passes `A11Y_AUDIT_RESOLVER` pointing at
`scripts/lib/headless-browser.mjs` — but no longer names `launchHeadlessChrome` anywhere.

The gap is that the wrapper validates everything *except* that harness. It preflights the server, the
page-world script, and the contrast oracle, each exiting 1 as its own documented "harness failure"
arm. The harness path was written inline in `scan_viewport` and never checked. So a renamed or missing
export does not produce this gate's exit 1; it produces an import error inside the runner:

```
a11y: 390x844 — harness failure: mod.launchHeadlessChrome is not a function
```

which is the file's own stated failure mode for a gate that cannot grade, arriving one layer down and
twice — once per viewport — after two Chromium launches have already been attempted.

## Fix

The archived capsule is frozen (`scripts/golden-g12-status-consistency.sh:17` calls archive
"historical records"; `scripts/golden-g13-script-orphans.sh:78` excludes it), so the story's assertion
could not be edited to chase the refactor — the code had to satisfy it. `a11y-audit.sh` now hoists the
harness to a single `HARNESS` declaration next to its other inputs, preflights that the module exports
`launchHeadlessChrome(`, and reuses that same variable for `A11Y_AUDIT_RESOLVER` so the checked path
and the launched path cannot drift. A pattern without the parenthesis would have passed on
`launchHeadlessChromeRenamed`; the first version of this check did exactly that until a deliberate
false rename caught it.

## Evidence

With the export renamed, the wrapper now refuses before launching anything:

```
a11y: …/scripts/lib/headless-browser.mjs does not export launchHeadlessChrome; this gate cannot launch a browser.
```

And the directive passes: `test -x … && grep -q launchHeadlessChrome … && grep -q 'EXIT_CODE=2' …` → rc 0.
