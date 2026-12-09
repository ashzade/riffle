# BUG-2026-12-09T03-15-00Z: the Release job has been unrunnable since it was wired — semantic-release 26 needs Node ≥26.13, the job runs Node 22

**Date:** 2026-12-09
**Severity:** medium (no version bumps or release notes are being cut)
**Priority:** P2
**Scope:** `.github/workflows/ci.yml` (Release job) — latent since f37c7a7 wired semantic-release ^26.0.1 on Node 22
**Status:** fixed — Release job on Node 26 (f1aef47); run 48223721325 fully green, v1.2.0 cut
**Story:** fix
- **Found:** 2026-12-09, run `48216629497` — the first run since `chore(release): wire
  semantic-release` (`f37c7a7`, 2026-12-06) in which the `check` job went green and the
  Release job (`needs: check`) actually executed.

## Symptom

```
[semantic-release]: node version >=26.13 is required. Found v22.23.5.
```

Job `Release (semantic-release)` fails in 22s on every push to main with a green `check`.

## Root cause

`f37c7a7` wired the job with `semantic-release: ^26.0.1` (devDependency) and
`actions/setup-node` at `node-version: '22'`. semantic-release 26.0.x declares
`engines: { node: '>=26.13' }` (verified via `npm view semantic-release@26.0.1 engines`).
The mismatch was latent for three days because the `check` job — red since 2026-12-02 —
gated the Release job off entirely.

## Fix

Bump the release job's `node-version` to `'26'`. The job runs nothing but
`npx semantic-release` (plugins are plain JS), so the bump is contained to the one job
that needs it; the `check` job stays on Node 22, matching `engines: >=22.8.0`.

Rejected alternative: pinning `semantic-release` back to `^25.0.9` (engines
`^22.14 || >=24.10`) — works, but strands the project on the previous major the day
after wiring the current one, and the next `npm update` would re-break it.

## Verification

- `actionlint`-style YAML sanity locally; the real proof is the next push to main
  running `npx semantic-release` under Node 26 and cutting a release from the backlog
  since `v1.1.0`.

## Changelog

- 2026-12-09: filed with root cause and fix during post-land CI watch of
  `BUG-2026-12-08T19-56-16Z`'s landing (`cce3346`, check job GREEN).
