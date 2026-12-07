# Build & Verification Plan (pi.dev + omlx)

Grounded 2026-12-06 at HEAD `bdc2843` on `chore/wire-semantic-release`. Every
command below was read from `package.json`, `scripts/`, `.github/workflows/ci.yml`,
`CONVENTIONS.md`, `specs/state.yaml`, or run/verified on this machine today.

## 0. Prerequisites

| Prereq | State on this machine (2026-12-06) |
|---|---|
| Node >= 22.8 (`package.json` engines) | v26.14.0 — OK |
| `npm ci` (committed `package-lock.json`) | node_modules present |
| omlx server | 0.8.5, up on `127.0.0.1:8000`, serving `unsloth/Qwen4-35B-A3B-GGUF:UD-Q4_K_M` (OpenAI-compatible; vision; 1M context reported) |
| pi CLI | 1.8.0 at `/opt/homebrew/bin/pi`; `~/.pi/agent/models.json` has the `omlx` provider (baseUrl `http://127.0.0.1:8000/v1`, `qwen-chat-template` thinking compat). `omlx launch pi` re-wires it if needed |
| Chromium for browser suites | Playwright `chromium-1255` present; `findChrome()` in `scripts/lib/headless-browser.mjs` |
| `.env` | present (5.5KB — do not print/commit). `GEMINI_API_KEY` optional (deterministic fallback); `JWT_SECRET` required for production boot; `ADMIN_API_KEY` for admin routes; `SQL_*` optional → JSON-file mode |
| Python pipeline env | `cd riffle-pipeline && uv sync --extra nlp`; spaCy optional — offline mode removes the API key from the picture so tests exercise the deterministic path |

Note: pi's `settings.json` currently has `defaultProvider: ollama`
(`127.0.0.1:12345`, Qwen3.8-Flash). When you want omlx-served models, select the
provider/model explicitly — do not assume the default.

## 1. Gate order (cheapest first — CONVENTIONS.md shift-left)

1. `npm run typecheck` — `tsc --noEmit`. **Verified clean 2026-12-06** (exit 0).
2. `npm run lint` — expect 0 errors; ~49–51 warnings is the recorded baseline
   (`specs/state.yaml`). A new warning in a touched file is yours, not baseline.
3. `npm test` — `scripts/run-tests.sh`: `node --import tsx --test tests/*.test.ts`
   with isolated `DATA_DIR=/tmp/riffle-test-data`, `LOG_DIR=/tmp/riffle-test-logs`.
   Last release record: 667 run / 663 pass / 0 fail / 4 skip.
   **Verified baseline on this machine, 2026-12-06 (clean run):** 669 tests /
   665 pass / 0 fail / 4 skip / 0 cancelled, `SUITE_EXIT=0`, duration **781.8s
   (13.03 min)** — a full run exceeds a 420s foreground window here, so run it
   as a background job or with a generous timeout. (An earlier same-day run under
   overlapping load reported 3 failures — 1 named: `headlessBrowserReap.test.ts`
   "the orphan must still own the CDP port", a single 1200ms fetch with no retry;
   2 unnamed, lost to output truncation. None reproduced on the clean run. The
   reap test's one-shot CDP probe is load-sensitive by construction: under
   parallel browser load a healthy orphan can miss the 1200ms window. If it
   recurs on a clean machine, it is a real defect — log it, do not wave it off.)
   `tally-guard.mjs` must
   pass: it fails the run when the reporter's own tally disagrees with the exit
   code, because `node --test` exits 0 when a test is cancelled by its parent
   (2026-11-28: four browser-contract tests were lost that way printing `fail 0`).
4. `npm run test:coverage` — 64% line floor over `src/**` + `server/**` (re-based
   from 80; ratchet order recorded in `specs/bugs/BUG-2026-12-06T13-30-00Z`:
   contentPool → archiveStore → preNarrated → sources → instrumented frontend
   runner). Named weak files from the release run: share 42%, visitMeta 70%,
   telemetryService 78%, mediaSuppression 78%.
5. `npm run deploy:check` — `scripts/deploy-check.mjs` walks the real module
   graph from `server.ts` against the real `Dockerfile`. Catches the two
   fatal-in-image classes: a module-scope import of a devDependency, and an
   imported file the runtime stage never copied. Both happened historically;
   either throws `ERR_MODULE_NOT_FOUND` before `listen()` — crash loop, no port,
   no `/healthz` (README "Why there is a deploy check").
6. `npm run a11y:audit` — WCAG 2.2 AA on the reader surface at 390x844, measured
   against a **served** page (opacity modifiers, gradient stops and overlay
   blends move the effective ground; source-literal arithmetic cannot certify).
   Exit contract: 0 clean-or-waived, 1 could-not-grade (includes "the browser
   never started" and "contrast was never measured"), 2 findings. All three
   non-green paths fail the gate. Needs a server on :3000 — CI pattern: start
   `tsx server.ts` with a seeded `DATA_DIR`, wait for `/feed`, then audit
   (`.github/workflows/ci.yml` lines 57-78).
7. `npm run build` — vite build into `dist/`.
8. `npm run feed:audit` — legibility + page-ground battery. It evaluates **zero**
   WCAG criteria (that gap is epic e05); do not read it as an a11y pass.
9. `npm run check` — lint + typecheck + deploy:check + a11y:audit combined.
10. Deeper, as the change demands:
    - `npm run measure:dcr` — `scripts/dcr-inflation-measure.mjs`, the real-browser
      harness that disproved the e02 epic premise (a swipe emitted nothing at all
      because the emitting block sat behind a latch its callers had already set).
      It is a gate, not a disproof.
    - `npm run deck:e2e` — `scripts/deck-e2e-smoke.mjs`.
    - `npm run a11y:audit` battery controls: `tests/a11yGate.test.ts` pins that
      the gate can fail (control 36 was broken at HEAD once and repaired).

## 2. Python pipeline verification

```bash
cd riffle-pipeline
uv sync --frozen            # CI uses --frozen: catches lockfile/pyproject drift
uv run ruff check .
uv run pytest -q            # 22 test files; spaCy deliberately absent in CI —
                            # the conservative fragment-check heuristic fallback
                            # is the configuration these tests were written against
uv run riffle doctor        # config / prompts / key / spaCy health
uv run riffle golden --compare config/golden-baseline.json --fail-on-regression
```

Note (verified 2026-12-06): `config/golden-baseline.json` does **not** exist yet
— the compare gate above cannot run until `uv run riffle golden --record
config/golden-baseline.json` has been executed once (open item from
`docs/v2/riffle-deck-pipeline-audit.md`, delivery gaps §3).

### 2b. Pipeline → app bridge verification (docs/v2/riffle-deck-app-bridge.md)

- `npm run deck:e2e` — drives the shipped CLI, the pool file, a real boot
  (archive hydration, safety sweep, deck import loop) and `POST /api/feed` in a
  scratch `DATA_DIR`. **Needs network** (publishing runs the real safety gate),
  so it is not in CI; run it after touching the pipeline's output shape or
  anything in `server/deckPipeline/`. It also replays a pass's worth of requests
  against the rate-limit buckets and fails if the feed refuses mid-pass.
- Auto-import: a running dev server imports published decks on its own — 8s
  after boot, then every 15 minutes. `DECK_AUTOREIMPORT=0` off / `=1` on in
  production (off by default there); `RIFFLE_DECK_DIR` must agree with
  `RIFFLE_PUBLISHED_DIR` or the loop builds decks the app never sees (bridge
  doc, "Gaps, deliberately left open").
- The build loop (`npm run deck:loop` / `deck:once`, or auto-started by
  `npm run dev` when `RIFFLE_LOOP=1` + `GEMINI_API_KEY` + a pipeline checkout
  exist) keeps `out/loop/ledger.json`: published/review-queued titles are never
  re-picked; quota-died builds retry next pass; a pass stops when every build
  failed on the same quota message.
- Import gates to know when a deck is refused: `validation.passed !== true`,
  missing attribution, non-English, empty deck, card count contradicting
  `tracking.cards_final` (document gate); then the app floor — fewer than 6
  cards, hook under 50 chars, unrecognised license — then the strict
  fail-closed safety gate. `--force` buys a local look only, never the
  attribution/card-count refusals.

Nothing in the Node CI runs the pipeline; the separate `pipeline` job exists
because "a change to the app used to be able to land alongside 545 Python tests
nobody executed" (ci.yml comment).

## 3. Runtime smoke (cold disk is the normal case)

- Seeding the 9 built-in topics on an empty `DATA_DIR` measured **37.5s before
  `listen()`** (warm: 0.15s); `BOOT_STEP_TIMEOUT_MS` defaults to 45000. A slower
  machine or a bigger pool can breach it — watch for it when verifying here.
- `GET /healthz` answers as soon as the port is open; `/readyz` checks the DB.
- File mode (no `SQL_HOST`): bookmarks and telemetry persistence no-op; feed and
  media still work. That is the correct smoke config for a no-DB machine.
- Post-deploy: `scripts/run-smoke.sh` against `smoke-checks.yaml`. The CI splices
  `DEPLOY_URL` into a **temp copy** of the file because run-smoke.sh takes
  base_url from the file and ignores its argv — passing the URL as argv would
  smoke localhost:8080 and report green without ever contacting the deployment
  (ci.yml lines 142-145 name this trap).
- `tests/postDeploySmoke.test.ts` executes the same checks on every `npm test`
  run, so the smoke job skipping (no `DEPLOY_URL`) never becomes the only
  honest thing.

## 4. Known failure points (grounded, with where each is recorded)

- **`ERR_MODULE_NOT_FOUND` in the image** — devDependency imported at module
  scope, or file not copied by the runtime stage. `deploy:check` exists because
  both happened (README).
- **Cancelled tests reporting `fail 0`** — `node --test` exits 0 when a test is
  cancelled by its parent; `run-tests.sh` + `tally-guard.mjs` are the control.
- **a11y gate harness failure masquerading as a verdict** — ci.yml uses
  `|| rc=$?` to re-exit with the gate's own code; exit codes outside 0/1/2 fail
  the step ("the e04 post-deploy-smoke failure, in a new place").
- **Rate limits key off `req.ip` and `trust proxy` is not set** — behind Render's
  LB every visitor can share one bucket; enabling `trust proxy` blindly lets a
  client spoof `X-Forwarded-For` to escape `server/rateLimit.ts` (README).
- **Supabase pooler TLS** — `SQL_SSL=false` is *not* the fix; the pooler requires
  TLS and needs `SQL_SSL_CA` (its root CA is in no OS trust store), else
  `/readyz` reports `db: down` (README).
- **Vendored bigpowers helpers partially broken here** — `scripts/bp-yaml-set.sh`
  and several `validate-*.sh` need missing `yaml-tools.py` entries / `website/` /
  `bigpowers-mcp/` (`specs/state.yaml` session summary). Edit specs YAML directly;
  only `validate-specs-yaml.sh` and `golden-g12-status-consistency.sh` are
  meaningful on this repo.
- **`land-branch.sh` copies** — use the **repo's** script, not
  `~/.npm/_npx/*/node_modules/bigpowers/scripts/` (upstream lags; one cached copy
  landed `main` without story trailers and printed a false "Branch removed").
  A squash land executes the **default branch's** copy — a branch that edits the
  land script shows no effect until the *following* land.
- **Git guard hooks** block direct commits/merges on `main`, `git branch -D`,
  `git restore`, `git clean` (AGENTS.md). Never delete an unmerged branch; fold
  superseded ones with `git merge -s ours` first.
- **agent_team under pi-web** — children re-execute the parent entry script and
  die with `Unknown option '--mode'` (`specs/bugs/BUG-2026-12-02T14-10-00Z`).
  Graphs launch only when the parent is the pi CLI. If `PI_WEB_HOSTNAME` is set,
  plan in-parent and say why; do not promise a graph run.
- **Vacuous copy assertions** — the honesty test's note matcher was once keyed on
  a hand-typed fragment; after any copy change it matched nothing and silently
  turned every "this note must be absent" assertion into a vacuous pass.
  `endNotePattern()` is now built from the three exported strings and the
  hardcoded-copy guard checks each (`specs/state.yaml` copy_fix). When touching
  copy, re-check that guard.
- **Suite duration on this machine** — measured 781.8s (13.03 min) for a clean
  full run, 2026-12-06. Use the narrowest check that reproduces the change first:
  `node --import tsx --test tests/<file>.test.ts` (CONVENTIONS.md), full suite in background.
- **Tree is mid-flight** — `chore/wire-semantic-release` carries 7 modified files
  + untracked `.releaserc.json` (semantic-release wiring: exec plugin bumps
  package.json, runs `scripts/sync-version-mirrors.sh`, git plugin commits + tags
  `v*`; only after `check` is green). The CI `release` job has never run on main.
  Verify release behaviour only after it lands; the first run derives from v1.1.0.

## 5. pi.dev + omlx operating notes

- **omlx**: `omlx start|stop|restart|diagnose|cluster|serve|launch`. Managed
  server on :8000, OpenAI-compatible. `omlx launch pi --model <id>` configures
  and launches pi against the running server (it also supports claude, codex,
  opencode, hermes, etc.).
- **pi**: 1.8.0; provider config in `~/.pi/agent/models.json` (omlx provider
  present, `qwen-chat-template` thinking compat); `settings.json` packages include
  `bigpowers`, `impeccable`, `pi-multiagent`, `pi-parallel-sessions`.
- **bigpowers workflow in-repo**: `specs/state.yaml` is the session cockpit
  (update on handoff); `handoff.next_skill` routes (survey-context, plan-work,
  develop-tdd, verify-work). Scope ONE story (`eNNsNN`) per run; stop after
  landing. All planning output goes in `specs/`.
- **Graphs**: `bp-plan-graph.json` (planner → architect critic) and
  `bp-review-graph.json` (ui-design-critic + architect critic, parallel).
  Children get read/grep/find/ls only — every file change, test run, and land
  stays in the parent. `tests/agentGraphSchema.test.ts` pins both files to the
  tool's schema, so a hand-edit the tool would reject fails `npm test` instead of
  costing a launch attempt.
- **impeccable**: front-end changes require the impeccable skill, respect
  `PRODUCT.md`/`DESIGN.md`, run an audit + polish pass after changes, and
  `npx impeccable detect` on modified UI files. The detector is pinned at 4.11.1
  because the feed-audit baseline is a measurement of that build
  (`specs/product/SCOPE_LATEST.yaml` constraints). User reviews UI changes
  through headless screenshots before merge.

## 6. Verification checklist for a change (copy-paste)

```bash
npm run typecheck && npm run lint                 # preflight part 1
node --import tsx --test tests/<narrow>.test.ts   # narrowest reproduction first
npm test                                          # full suite (background here)
npm run test:coverage                             # 64% line floor
npm run deploy:check                              # image module graph
npm run build
# UI touched:
#   serve with seeded DATA_DIR, then:
npm run a11y:audit                                # 0/1/2 contract
npx impeccable detect <modified ui files>
# pipeline touched:
cd riffle-pipeline && uv sync --frozen && uv run ruff check . && uv run pytest -q
```

Land only with the repo's script:
`GIT_BIGPOWERS_LAND=1 bash scripts/land-branch.sh <branch> "<msg>"` (solo-git
mode; no `gh pr` ceremony unless asked). Never commit directly to `main`.
