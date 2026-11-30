# Story e04.3 — Deploy image audit reads as a named CI gate

**type:** fix
**risk:** P2
**context:** ops
**bcps:** 1
**spec:** `e04s03-deploy-check-ci-gate.md`
**tasks:** `e04s03-tasks.yaml`
**epic:** e04 · **delta:** MODIFIED · **depends_on:** none

## 1. Business narrative

`scripts/deploy-check.mjs` walks the server module graph and compares it against the
runtime `COPY` list in the `Dockerfile` (`:116-153`), failing with
`<path> is imported by the server graph but the Dockerfile's runtime stage never copies it`
(`:153`). Its header records why it exists at all: two real production deploys crash-looped
because the runtime layer was missing a devDependency import and an uncopied
`firebase-applet-config.json`.

The audit is not missing from CI — it is *anonymous* in CI. `tests/deployImage.test.ts`
exists and runs inside `npm test`, which the `check` job executes. So a broken image today
surfaces as one opaque assertion among 426 tests, and the person reading the checks list has
to open the log to learn that the deploy artefact is what failed. `SCOPE_LATEST.yaml`
records the deploy gate as an operational requirement, which argues for a step named for the
thing it protects.

Two premises in the capsule need correcting before this story is built on:

1. Its `verify` talks about **"the node job"**. The workflow has jobs named `check`
   (`.github/workflows/ci.yml:10`, Node 22: install → lint → typecheck → test → build) and
   `pipeline` (Python). The step belongs in `check`, after Build.
2. It says CI would fail "among 415" tests and that "every one of the 285 commits on main is
   unattributed". Both numbers are stale: `npm test` is 426 tests, `git rev-list --count
   main` is 317, and `bash scripts/record-cycle-time.sh report` prints
   `unattributed … 307` of them. The direction of the claim is right — the metrics baseline
   does not exist — but a plan that cites the wrong denominator will be trusted less than it
   should be.

## 5. Solution and main flow

Name the gate, then start the attribution record it depends on.

1. Add a `Deploy image check` step to the `check` job, running `npm run deploy:check` after
   Build. `tests/deployImage.test.ts` stays: the step is for report clarity, the test is for
   local preflight (`npm run check` already chains lint → typecheck → `deploy:check`, so the
   same audit runs without a CI job).
2. Establish the metrics baseline. `specs/metrics/` does not exist, and the cycle-time report
   shows a single `__TOTAL__` row plus 307 unattributed commits. Land this story with a
   `Story: e04s03` commit trailer so the first attributed row appears, and record the
   baseline numbers where the epic's success criterion can point at them.

## 6. Constraints and alternative flows

- The step must not duplicate work in a way that hides failures. Keeping both the named step
  and the unit test is deliberate: the step names the gate, the test keeps local preflight
  honest. The commit states which one a reader should trust for a red build — the step,
  because it is what blocks a land.
- Attribution is a trailer convention, not a new tool. `scripts/record-cycle-time.sh` already
  reads `Story:` trailers; inventing a parallel mechanism would fragment the report.
- No new secrets, no deploy step. The audit checks image contents statically; nothing here
  contacts a registry or a host.
- Alternative considered: deleting `tests/deployImage.test.ts` so only the named step runs the
  audit. Rejected — that removes the audit from `npm run check` and from every contributor's
  local loop to save one duplicated CI step.

## Requirements

#### MODIFIED: The deploy gate is named in the checks list
**Before:** the image audit runs only as one assertion inside `npm test`; a red deploy image
reads as a test failure.
**After:** `.github/workflows/ci.yml` has a `Deploy image check` step running
`npm run deploy:check` in the `check` job after Build, and the unit test remains for local
preflight.

#### ADDED: A starting point for cycle-time attribution
**Before:** `specs/metrics/` does not exist and 307 of 317 commits on `main` carry no `Story:`
trailer, so the report shows one `__TOTAL__` row.
**After:** this story lands with a `Story: e04s03` trailer and the report shows it, giving the
epic's success criterion a baseline to measure against.

## 17. Acceptance Criteria

```gherkin
Scenario: A removed COPY line reads as a deploy-check failure  [FAILS — no such step in ci.yml]
  Given a Dockerfile runtime COPY line removed on a branch
  When CI runs
  Then a step named for deploy:check fails
  And the failure is identifiable from the checks list without opening the log

Scenario: An unchanged tree keeps the step green
  Given the current Dockerfile and module graph
  When npm run deploy:check executes
  Then it exits 0

Scenario: The first attributed cycle-time row exists
  Given scripts/record-cycle-time.sh reads Story trailers from commit messages
  When the report runs after this story lands
  Then it lists e04s03
  And specs/metrics/ holds the recorded baseline

Scenario: Local preflight still runs the audit without CI
  Given a contributor who never pushes
  When npm run check executes
  Then deploy:check runs as part of it
```

## Implementation Steps

1. **Task 1 — add the CI step.** `Deploy image check` running `npm run deploy:check` in the
   `check` job after Build; keep `tests/deployImage.test.ts`. Verify:
   `grep -q 'npm run deploy:check' .github/workflows/ci.yml`
2. **Task 2 — establish the metrics baseline.** Land with a `Story: e04s03` trailer; record
   the report output under `specs/metrics/`. Verify:
   `bash scripts/record-cycle-time.sh report | grep -q 'e04s03'`

## Verification Script

```bash
grep -q 'npm run deploy:check' .github/workflows/ci.yml
npm run deploy:check; echo "deploy:check exit=$?"
test -f tests/deployImage.test.ts
bash scripts/record-cycle-time.sh report | grep -E 'e04s03|__TOTAL__'
```

Story-level gate: `grep -q 'npm run deploy:check' .github/workflows/ci.yml`

## Measurements

Filled during implementation, from runs of the code:

```
attributed stories before 0
attributed stories after  <n>
unattributed commits at baseline 307
```

Plan-time reference: `bash scripts/record-cycle-time.sh report` prints
`__TOTAL__ 218.8036` and `unattributed 218.80 307 36609 min`, with `ADDITIVITY: PASS`.

## Out of scope

- Adding a deploy job or a `DEPLOY_URL` — that is e04s01.
- Rewriting `deploy-check.mjs`. The audit works; this story only names where it runs.
- Retroactively attributing 307 commits. The baseline starts here; back-filling history would
  invent cycle-time data that was never measured.
- Docker build caching or image-size work.

## Risks

- **Duplicated signal.** The audit now fails in two places. Mitigation: constraint above names
  the step as authoritative for a red land, and the test stays for local speed.
- **Trailer discipline decays.** One attributed story proves nothing if the next twenty commits
  are unattributed. Mitigation: the convention is recorded in `specs/metrics/` alongside the
  baseline it establishes.
- **A stale capsule number re-enters the plan.** Mitigation: this story corrects 415→426 and
  285→317 in the plan text itself rather than only in prose.

## Outcome (2026-11-29)

`npm run deploy:check` now runs on CI as a step named **Deploy check**, and
`tests/deployImage.test.ts` asserts both the step name and the command, so the gate cannot be quietly
removed. Findings: **1 medium (the audit was never invoked by CI) / 0 high.**

**Control 41 did not bite at first, and that was the useful result.** My first mutation commented out
`COPY --from=builder /app/dist ./dist`, which reads like the scariest line in the file — no client bundle.
The audit parses only the *server module graph* against `COPY --from=builder /app/<path>` lines, so `dist`
is outside what it knows and the control passed against a genuinely broken image. A control that passes on
the broken state reports coverage that does not exist, which is the failure mode this whole epic is about.
The biting version removes `COPY --from=builder /app/server ./server`, a directory the graph imports and the
Dockerfile still appears to satisfy at a glance.

