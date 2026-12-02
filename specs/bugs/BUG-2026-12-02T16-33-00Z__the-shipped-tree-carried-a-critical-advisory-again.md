# BUG-2026-12-02T16-33-00Z — the shipped tree carried a critical advisory the audit gate had already caught once

**Date:** 2026-12-02
**Severity:** high
**Priority:** P1
**Scope:** `package.json` `overrides`, production dependency tree
**Status:** fixed — both advisories overridden out of the shipped graph; the gate is green again
**Fixed:** 2026-12-02
**Story:** found while landing the harness-graphs branch
**Anchors:** `scripts/test-prod-dependency-audit.sh`
**Related:** BUG-2026-11-03-prod-dependency-advisories

## Symptom

```
=== test-prod-dependency-audit.sh ===
  FAIL 2 advisories in the production dependency tree:
      critical  websocket-driver  websocket-driver: Denial of service triggered by malformed Sec-WebSocket-Key1 header
      high      ws                ws: Memory exhaustion DoS via unbounded automatic pong responses
0 passed, 1 failed
```

`npm audit --omit=dev --json` resolves them to five advisories on `websocket-driver` (range `<=0.8.0`)
— GHSA-c4gv-fww2-jp3r, GHSA-v36f-rjg3-3v46, GHSA-9g4r-f5gq-qjrr, GHSA-7487-9gcw-9w8w,
GHSA-v674-7268-hvqh — and one on `ws` (range `8.0.0 - 8.22.2`) — GHSA-37g9-w4hg-h9qr. Both report
`fixAvailable: true`.

## Cause

The gate that closed BUG-2026-11-03-prod-dependency-advisories asserts the *current* tree, and the
tree had moved since: two transitive packages fell behind their patches. Neither is a direct
dependency, so nothing in `package.json` bounded them:

```
$ npm ls ws websocket-driver
├─┬ @google/genai@2.32.0
│ └── ws@8.22.1                        # requires ^8.18.0
└─┬ firebase@13.3.0
  └─┬ @firebase/database@1.1.6
    └─┬ faye-websocket@0.11.4
      └── websocket-driver@0.7.5       # requires >=0.5.1
```

Both requirements admit the patched release (`ws` 8.23.1 satisfies `^8.18.0`; `websocket-driver` 0.8.3
satisfies `>=0.5.1`), so this is a version ceiling, not an API conflict: every installed version came
from a lockfile resolved before the patches landed, not from a constraint that excludes them.

## Fix

Extend the existing `overrides` block, which already pins `@grpc/grpc-js` and `esbuild` for the same
reason. `^8.23.1` and `^0.8.3` stay semver-compatible with what the parents ask for, so the resolution
stays legal for `@google/genai` and `faye-websocket` instead of forcing a version they reject.

No source change: neither package is imported directly (`grep -rn "from 'ws'\|websocket-driver"
src/ server/` returns nothing), so the only consumers are the two parents' own transports.

## Evidence

```
=== test-prod-dependency-audit.sh ===
  PASS no advisories in the production dependency tree (npm audit --omit=dev)
1 passed, 0 failed
```
