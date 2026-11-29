# Story e04.1 — Post-deploy smoke reaches the live service

**type:** feature
**risk:** P2
**context:** ops
**bcps:** 2
**spec:** `e04s01-post-deploy-smoke.md`
**tasks:** `e04s01-tasks.yaml`
**epic:** e04 · **delta:** ADDED · **depends_on:** none

## 1. Business narrative

`scripts/run-smoke.sh` is vendored, tracked, and has nothing to read. It looks for
`smoke-checks.yaml` at the repo root; that file does not exist (`ls smoke-checks.yaml` →
`No such file or directory`), so the runner silently degrades to *single URL mode* — one
`curl` against whatever base URL it is handed:

```
elif [ -n "$BASE_URL" ]; then
  echo "Single URL mode: $BASE_URL"
  run_single_url_check "$BASE_URL" "Baseline"
```

That is a green result for a deploy that is serving errors on every route but one. CI
makes the gap total: `.github/workflows/ci.yml` has two jobs, `check` (install, lint,
typecheck, test, build) and `pipeline` (Python). Neither touches a running service. A
container that crash-loops on boot can pass this pipeline, and the epic's exit criterion —
preflight, `deploy:check` and a post-deploy smoke green in CI on every land — is not
reachable.

The routes the checks file needs already exist and answer cheaply:

| Route | Anchor | Body |
|---|---|---|
| `GET /healthz` | `server.ts:1689` | `{ status: 'ok', uptime }` — static, no dependency |
| `GET /api/feed/health` | `server.ts:1493` | `{ status: 'healthy', pool, metrics, archive, media }` |
| `GET /readyz` | `server.ts:~1697` | `200` or `503`; issues `SELECT 1` when the DB layer is active |

`/healthz` alone is not proof of a healthy service: it answers 200 with no dependency
check. `/readyz` is the endpoint that pulls a broken pool out of the load balancer, so the
checks file should weigh it alongside the two routes task 1 names.

## 5. Solution and main flow

Give the vendored runner something to read, then make CI read it against a real URL.

1. Author `smoke-checks.yaml` at the repo root in the shape `run-smoke.sh` parses
   line-by-line: `base_url`, then `checks[]` with `name`, `path`, `expected_status`,
   `content_signal`.
2. Checks: `/healthz` expecting 200 and `ok`; `/api/feed/health` expecting 200 and
   `healthy`. `/readyz` is added only if it is named in task 1's `verify` in the same
   commit — the format is the runner's, not this story's to invent.
3. Add a `smoke` job to `ci.yml` that runs `bash scripts/run-smoke.sh` against
   `${{ vars.DEPLOY_URL }}` and is **skipped, not failed**, when the variable is unset. The
   repo has a private-demo remote and forks; a required deploy URL would turn every fork red.
4. Prove the runner is not vacuous: run the checks file against a closed port and confirm a
   non-zero exit. Without this step the job can go green while asserting nothing, which is
   the failure class this epic already documents in e01s01 and e02s01.

## 6. Constraints and alternative flows

- **Skip, never fail, without a target URL.** `if: vars.DEPLOY_URL != ''` on the step or job.
  A missing deployment target is not a broken build.
- The checks file must not embed secrets or auth headers. All three routes are unauthenticated
  by design; if a future check needs auth, that is a new story, not a flag added here.
- Single-URL mode stays available for manual use (`bash scripts/run-smoke.sh <url>`), but CI
  must always pass the checks file explicitly so the vacuous path is unreachable in automation.
- The runner shells out to Python via `scripts/lib/python-env.sh`; CI must have a usable
  interpreter or the job fails for harness reasons. Verify locally before pushing.
- Alternative considered: a Node smoke script reusing `tests/`' fetch helpers. Rejected — the
  runner is already vendored and tracked, and rewriting it duplicates the `smoke-test` skill.

## Requirements

#### ADDED: A checks file the runner can read
`smoke-checks.yaml` declares `base_url` and at least the two existing routes with expected
status and content signal. Today the file is absent and the runner degrades to one bare curl.

#### ADDED: CI asserts against a live service, honestly
**Before:** CI never contacts a running service; a boot-crashing container passes.
**After:** a `smoke` job runs the checks file against `vars.DEPLOY_URL` and is skipped, not
failed, when that variable is unset.

#### ADDED: Vacuity is disproved, not assumed
Running the checks file against a closed port exits non-zero.

## 17. Acceptance Criteria

```gherkin
Scenario: The deployed service answers the checks  [FAILS — smoke-checks.yaml does not exist]
  Given a deployed URL
  When bash scripts/run-smoke.sh executes smoke-checks.yaml against it
  Then GET /healthz returns 200 with content signal ok
  And GET /api/feed/health returns 200 with content signal healthy

Scenario: A refusal is reported as failure
  Given a URL that refuses connections
  When the runner executes with the same checks file
  Then it exits non-zero
  And it does not report a vacuous pass

Scenario: Forks and preview environments are not punished
  Given a repository without DEPLOY_URL configured
  When CI runs
  Then the smoke job is skipped
  And the workflow is not red

Scenario: CI cannot fall back to single-URL mode by accident
  Given the smoke job's command line
  Then the checks file is passed explicitly
  And the job fails if the file is missing
```

## Implementation Steps

1. **Task 1 — author the checks file.** `smoke-checks.yaml` at the repo root, format per
   `scripts/run-smoke.sh`'s parser: `base_url`, then `checks[]` with `name`, `path`,
   `expected_status`, `content_signal`. Routes: `GET /healthz` (`server.ts:1689`),
   `GET /api/feed/health` (`server.ts:1493`). Verify:
   `python3 -c "import yaml; d=yaml.safe_load(open('smoke-checks.yaml')); assert d['base_url']; assert any(c['path']=='/healthz' for c in d['checks']); assert any(c['path']=='/api/feed/health' for c in d['checks'])"`
2. **Task 2 — add the CI job.** Run the checks file against `${{ vars.DEPLOY_URL }}`; skip
   when unset. Verify: `grep -q 'run-smoke.sh' .github/workflows/ci.yml`.
3. **Task 3 — anti-vacuity proof.** Closed port, non-zero exit. Verify:
   `test -f smoke-checks.yaml && ! bash scripts/run-smoke.sh http://127.0.0.1:9 smoke-checks.yaml >/dev/null 2>&1`

## Verification Script

```bash
bash scripts/validate-specs-yaml.sh
test -f smoke-checks.yaml && python3 -c "import yaml;d=yaml.safe_load(open('smoke-checks.yaml'));print(len(d['checks']),'checks')"
! bash scripts/run-smoke.sh http://127.0.0.1:9 smoke-checks.yaml >/dev/null 2>&1 && echo "closed port: FAILS as required"
grep -q 'run-smoke.sh' .github/workflows/ci.yml
```

Story-level gate: `test -f smoke-checks.yaml && grep -q 'run-smoke.sh' .github/workflows/ci.yml`

## Measurements

Filled during implementation, from runs of the code:

```
checks defined <n>
closed-port run exit <n>      # must be non-zero
live run against DEPLOY_URL <pass/fail>
```

Plan-time reference: `ls smoke-checks.yaml` reports no such file, and
`bash scripts/run-smoke.sh http://127.0.0.1:9` alone would enter single-URL mode rather
than refusing to check anything.

## Out of scope

- Adding a deploy step. This repo lands via `land-branch.sh` and deploys outside CI; the smoke
  job consumes `DEPLOY_URL`, it does not produce a deployment.
- `deploy:check` in CI, which is e04s03.
- Making `/healthz` dependency-aware. `server.ts` already exposes `/readyz` for that; changing
  `/healthz` semantics would surprise the load balancer.
- Authenticated or signed checks.

## Risks

- **A green smoke job that verifies nothing.** Mitigation: task 3 is a required proof, not an
  optional run, and acceptance names the closed-port case.
- **The job never runs because no `DEPLOY_URL` is configured.** Honest outcome: it is reported
  as skipped, so the pipeline reads as "not checked" rather than "checked". Recorded in the job
  name and step name so it is visible in the checks list.
- **Runner drift.** `run-smoke.sh` is a vendored skill script; changing its parser would fork
  it from the skill. Mitigation: this story only supplies the data file it already expects.

## Outcome (2026-11-28)

Shipped on `feat/e04s01-post-deploy-smoke`. Both acceptance criteria are held by
`tests/postDeploySmoke.test.ts` (6 tests), which boots the real server from `server.ts` on an
OS-chosen port and runs the vendored runner against a temp copy of `smoke-checks.yaml`.

**The capsule's task 3 was not a valid proof.** Its verify command was
`bash scripts/run-smoke.sh http://127.0.0.1:9 smoke-checks.yaml`, but the runner consults `BASE_URL`
only in its *no-file* fallback (`scripts/run-smoke.sh:205`); when a checks file exists it reads
`base_url:` from the file and discards the argument. Run as written, that command smokes
`localhost:8080`, and on a machine where the dev server happens to be up it exits 0 — a green
anti-vacuity proof for a check that never contacted the closed port. Same shape as e01s01's release
gate that traced only prose: the command looks like a control and is not one. The test therefore
rewrites `base_url:` in a copy for every run, and control 38 mutates the CI job back to the tempting
wrong form to prove the wiring is asserted, not assumed.

**Three anti-vacuity assertions, each proven to bite:**

| Assertion | Mutation that must fail it |
|---|---|
| closed port fails the run | (baseline behaviour) |
| a `content_signal` nobody satisfies fails the run | control-free, asserted inline |
| a moved route is not satisfied by the SPA root answering 200 | control 39 renames `/api/feed/health` |
| CI splices `DEPLOY_URL` into `base_url`, not argv | control 38 |
| the checks file names both required routes | control 39 |

Control 39 initially did **not** bite, which exposed a weak assertion in my own test:
`text.includes('path: /api/feed/health')` also matched the mutated `/api/feed/healthX`. It is now an
anchored regex on the exact value. Battery: 39/39 biting.

**The battery harness had its own blind spot.** Its test-name extractor was anchored at column 0
(`/^test\('/gm`), so every test nested in a `describe` was invisible to the shape check that exists
to catch patterns matching nothing. `postDeploySmoke.test.ts` tripped it as a false "names no test";
the fix was to allow leading whitespace, not to flatten the suite.

**CI job skips when `DEPLOY_URL` is unset** (forks, private-demo remote), which is exactly why the
checks must also run under `npm test` — a job that can skip cannot be the only thing keeping the file
honest. `npm test` on this branch: 506 tests, 502 pass, 0 fail, 4 pre-existing slow-only skips, 0 cancelled.
