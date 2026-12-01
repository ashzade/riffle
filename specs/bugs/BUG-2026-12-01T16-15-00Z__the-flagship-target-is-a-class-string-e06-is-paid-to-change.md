# BUG-2026-12-01T16-15-00Z — the flagship target is a class string that e06 is paid to change

**Date:** 2026-12-01
**Severity:** medium
**Priority:** P2
**Scope:** `scripts/a11y-audit.sh:50` (`A11Y_AUDIT_TARGETS`), `scripts/lib/a11y-audit-run.mjs` (named-surface grading)
**Status:** open — demonstrated during verify-work for e05s02 by editing the very colour the target names
**Story:** found during e05s02; the fix belongs to e05 (the gate), the trigger is e06 (the palette)
**Anchors:** `specs/verifications/A11Y_BASELINE.md`, `specs/adr/ADR-0001-accessibility-posture.md`

## Symptom

The graded surface is addressed by a utility class that encodes the colour it is audited for:

```bash
TARGETS="${A11Y_AUDIT_TARGETS:-flagship-hint=p[class*=\"text-[#5B6B61]/70\"]}"
```

verify-work tested the waiver's scope by darkening that colour one step (`/70` → `/40`). The gate measured
the node axe found at **1.77:1**, refused the recorded 3.02:1 waiver, and exited 2 — the right verdict. It
also printed:

```
a11y: 1280x800 — flagship-hint not on screen (not graded)
```

The surface was plainly on screen; its class had simply stopped matching the selector.

## Why this is filed rather than cosmetic

e06's job is to move this colour above 4.5:1. The moment that happens, the class `text-[#5B6B61]/70`
disappears from the source, the flagship selector matches nothing, and the gate reports the product's
headline AA promise as *ungradeable*. The failure is loud enough not to be dangerous and quiet enough to
be misread: a reviewer sees "not graded" on a branch whose only change was fixing contrast, and concludes
the gate is broken rather than that the target needs re-pointing.

The exit code stays correct — a stale selector plus findings exits 2, and a stale selector alone exits 1,
because "could not grade what it promised" is not a pass. What is wrong is the diagnosis the report offers.

## Reproduction

```
python3 - <<'PY'   # or any edit that changes the hint's Tailwind colour class
... text-[#5B6B61]/70 -> text-[#5B6B61]/40 ...
PY
A11Y_AUDIT_URL=http://127.0.0.1:3000/feed A11Y_AUDIT_VIEWPORTS=1280x800 bash scripts/a11y-audit.sh
# "flagship-hint not on screen (not graded)" while the hint is visible; git checkout reverts
```

## Fix shape

Address the surface by what the reader sees, not by how it is styled. `A11Y_AUDIT_TARGETS` should accept a
text anchor alongside a selector — `flagship-hint=text:flip cards` — and resolve it the way onboarding is
already dismissed at `scripts/lib/a11y-audit-run.mjs:170`, which finds a button by `textContent`. When a
named target matches nothing, the report should say "no node matched the target selector" rather than
"not on screen", because those are different failures with different remedies.

## Verification

Add a case to tests/a11yGate.test.ts: a fixture whose hint carries a *different* class but the same copy
must still be graded from pixels, and a fixture with no matching node at all must exit 1 and name the
selector that matched nothing.
