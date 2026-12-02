# BUG-2026-12-02T16-32-00Z — a vendored gate asserted bigpowers' own layout and failed this app

**Date:** 2026-12-02
**Severity:** low
**Priority:** P2
**Scope:** `scripts/test-resolve-repo-root.sh`
**Status:** fixed — the package-layout half declares its premise and skips; the contract it guards is still asserted
**Fixed:** 2026-12-02
**Story:** found while landing the harness-graphs branch
**Anchors:** `scripts/lib/skill-common.sh` `resolve_repo_root`, `specs/bugs/BUG-2026-11-30T15-00-00Z__vendored-compliance-gates-assert-package-internals-that-consumers-lack.md`
**Related:** BUG-2026-11-30T15-00-00Z

## Symptom

```
=== test-resolve-repo-root.sh ===
  PASS consumer layout without skills/ resolves repo root (not scripts/)
  FAIL bigpowers repo: REPO_ROOT=… expected=…
```

The failure message is also wrong about the failure: `REPO_ROOT` equals `expected_root`. What is
actually false is the second clause of the `if`.

## Cause

The file is a vendored bigpowers regression test for issue #130 — making `resolve_repo_root()` return
the project instead of `scripts/` in a consumer layout. Its second assertion is written from inside
the package, and demands the package's own tree:

```bash
if [[ "$REPO_ROOT" == "$expected_root" && -d "$REPO_ROOT/skills" ]]; then
```

This repository is a consumer: it vendors `scripts/` and ships no `skills/` directory. The assertion
fails on a premise that cannot hold here, which is the same class as BUG-2026-11-30T15-00-00Z (six
compliance gates asserting package internals). The difference is that those six were fixed at the
runner level with a `|dep=` declaration; this one is a single clause *inside* a gate whose other half
is meaningful here, and skipping the whole gate would discard the only test of the contract this app
relies on.

The compound condition also conflates two verdicts into one message, so the gate reports the wrong
reason for its own failure.

## Fix

Split the assertion. `REPO_ROOT` must resolve to the project on every checkout, so it is asserted
unconditionally and fails on its own terms; the `skills/` tree is a package-layout premise, so when it
is absent the gate prints `SKIP` with the reason and counts it in a new `TA_SKIPPED` total. A skipped
premise is visible in the summary line rather than reported as a pass.

## Evidence

```
=== test-resolve-repo-root.sh ===
  PASS consumer layout without skills/ resolves repo root (not scripts/)
  SKIP no skills/ tree here — the package-layout half of this assertion does not apply to a consumer checkout
=== 1 passed, 0 failed, 1 skipped ===
```
