# BUG-2026-11-30T15-10-00Z — the production tree carried 26 advisories; two were unfixable and one advisory entry was wrong

**Date:** 2026-11-30
**Severity:** high
**Priority:** P1
**Scope:** `package.json` (overrides, `@sentry/node`), `package-lock.json`
**Status:** fixed — `npm audit --omit=dev` is clean; the audit gate is green
**Story:** e04s03 (metrics/delivery evidence closeout)
**anchors:** `package.json` (`overrides["@grpc/grpc-js"]`, `dependencies["@sentry/node"]`), `scripts/test-prod-dependency-audit.sh`, `src/firebase.ts`

## Symptom

The first honest run of the golden suite left exactly one deterministic gate red:

```
FAIL 26 advisories in the production dependency tree:
  high      firebase
  high      @firebase/firestore
  high      @grpc/grpc-js  …getAuthContext can return un…
  moderate  @opentelemetry/* (19 packages)
  moderate  @sentry/node, @sentry/opentelemetry, @prisma/instrumentation
```

`scripts/test-prod-dependency-audit.sh` has been asserting "zero advisories in the production tree"
since it was vendored. It had not run in this line of work, so the tree drifted to 26.

## Root cause

Three separate things, and the distinction matters because one of them is not our bug:

1. **`@grpc/grpc-js` is genuinely vulnerable.** `firebase@13.3.0` → `@firebase/firestore@4.20.0`
   (the current latest) declares `@grpc/grpc-js: ~1.9.0`, and the advisory is fixed in **1.13.6**. The
   vulnerable version is what upstream pins; no `npm update` can reach a patched release inside it.
2. **Sentry 8 ships an OTel 1.x tree.** `@sentry/node@8.55.2` pins `@opentelemetry/core ^1.30.1` and
   instrumentation in the 0.19–0.57 range, all below the patched lines (core ≥2.8.0, instrumentation
   ≥0.65/0.67/0.73/0.40). Fixing it means Sentry 11, which is where those OTel versions come from.
3. **The `firebase`/`@firebase/firestore` advisory rows are bad data.** npm's fix suggestion for both is
   `firebase@9.14.0` — a **downgrade four majors** below our version, and `latest` is 13.4.0. Treating
   that as "the fix is to go to 9.x" would have been the wrong action; the real vulnerability underneath
   is item 1, which those two rows inherit through `@grpc/grpc-js`.

## Fix

- `overrides["@grpc/grpc-js"] = "^1.13.6"`. This is safe *here* specifically because the gRPC transport
  is not in the reachable graph: firebase is browser-only (`src/firebase.ts`, bundled by Vite into the
  `firebase` chunk) and the server reads `firebase-applet-config.json` as a file, never importing the
  SDK. It is an override of a transitive pin, so it must be re-checked when firestore next ships a
  patched range.
- `@sentry/node` `^8.0.0` → `^11.21.0`, which pulls the patched OpenTelemetry line legitimately.
  Application surface is two calls — `Sentry.init({dsn, release, environment, tracesSampleRate})` and
  `app.use(Sentry.expressErrorHandler())` (`server.ts:489`) — both still exported by v11, verified with
  `npm run typecheck` and a direct import check.

## Verification

```
$ npm ls @grpc/grpc-js            → 1.14.7 (under firestore 4.20.0)
$ npm ls @sentry/node             → 11.21.0
$ bash scripts/test-prod-dependency-audit.sh
  PASS no advisories in the production dependency tree (npm audit --omit=dev)
$ npm run feed:audit:battery      → Controls: 41  biting: 41  broken: 0
$ npm run typecheck && npm test   → tsc clean; tests=518 pass=514 fail=0 skipped=4
$ npm run build                   → ✓ built (firebase chunk 563 kB, unchanged shape)
```

## Follow-up

`package.json` is deliberately a single minified line — mutation-battery control 18 matches against
`"feed:audit":"bash scripts/feed-audit.sh"` inside it. Reformatting the file silently breaks that
control, and the battery is what reports it.
