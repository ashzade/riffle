# 01 — Build & Verification Plan (v2, 2026-12-14)

Supersedes `docs/hermes/01-build-verification-plan.md` (2026-12-06) as the
operative plan; the Dec-6 file stays as the historical record. Everything
below marked *measured* was exercised on this machine at `main` @ `d71d259`.
Nothing here re-proposes work the Dec-11 audit already FIXED (see
`docs/AUDIT-RESULTS.md`).

## 1. Prerequisites (verified state, 2026-12-14)

| Prereq | State | Action |
|---|---|---|
| node ≥ 22.8.0 | ✅ v26.15.0 | none |
| `npm install` (517 pkgs) | ✅ installed | none |
| `.env` | ✅ present (5,594 B); `.env.example` 9,435 B | none — never hand-edit production JSON/data; use pipeline scripts |
| omlx model server | ✅ resident `mlx-community/Qwen4-35B-A3B-oQ4e-mtp` on `:8000/v1` (verified `/v1/models` 2026-12-14) | the GGUF quants recorded by earlier packs (`UD-Q4_K_M`, `UD-Q6_K_XL`) are no longer loaded — update any doc/pin naming them |
| pi | ✅ 1.9.0 at `/opt/homebrew/bin/pi` (Dec 6: 1.8.0) | config repaired 2026-12-14: `defaultProvider: omlx`, `defaultModel` + omlx registry now name the resident model (the stale GGUF id 404'd every session instantly; backup `models.json.bak-20261214`). Re-check `/v1/models` vs `defaultModel` before relying on a default |
| riffle-pipeline venv (uv) | ⚠️ not re-verified today | run `cd riffle-pipeline && uv sync --frozen` before pipeline work |
| **Playwright Chromium** | ✅ installed 2026-12-14 (owner-approved D1-A): `chromium-1255` + `chromium_headless_shell-1255` + `ffmpeg-1013` in `~/Library/Caches/ms-playwright` | `headless-browser.mjs` auto-discovers via the macOS cache walk — no env override needed. Suite re-run green (see §2.3) |
| **System Chrome / `IMPECCABLE_BROWSER`** | ✅ covered by the Chromium install | oracle tests (`a11yOracleCoverage`, `headlessBrowserReap`) pass with the cached browser; `IMPECCABLE_BROWSER` remains available as an explicit override |
| `riffle-pipeline/config/golden-baseline.json` | ❌ still missing (open since Dec 6) | delivery gap: generate + commit the golden baseline before `riffle golden --fail-on-regression` can gate anything |
| port 3000 | ✅ free | none |
| Postgres | optional locally | without `SQL_HOST` the app runs file-backed; bookmarks/telemetry no-op. A2 lesson: worktrees need `node_modules` + `.env` symlinked or gates cascade-fail |

## 2. Verification ladder — run order, measured results, expectations

Run in this order (cheap → expensive), exactly as `package.json` defines:

1. **`npm run typecheck`** — *measured ✅ clean* (`tsc --noEmit`). Expect: no
   output, exit 0.
2. **`npm run lint`** (`eslint .`) — *measured ❌ exit 1: 138 errors / 370
   warnings.* **All 138 errors live in untracked `.worktrees/` agent copies**
   (6 registered worktrees; `eslint .` scans them because `.worktrees/` is
   neither tracked-ignored nor in the eslint config's ignores). Main tree
   alone: **0 errors / 52 warnings** (≈ the 51-warning baseline, F8). Until
   worktrees are cleaned or excluded, treat `npm run lint` and `npm run
   check` as locally-red-by-environment; verify main-tree cleanliness with
   `git worktree list` + the per-file error scan documented in §4.
3. **`npm test`** (`bash scripts/run-tests.sh` → `node --import tsx --test
   tests/*.test.ts`) — *measured: `tests=893 pass=842 fail=1 skipped=46
   cancelled=4`.* Interpretation:
   - `fail=1` + `cancelled=4`: `tests/a11yOracleCoverage.test.ts` ("no
     Chromium browser found — set IMPECCABLE_BROWSER…") and
     `tests/headlessBrowserReap.test.ts` ("harness died before announcing a
     browser"). **Both are the missing-browser prereq, not regressions.**
   - `skipped=46`: the six browser-gated files (`a11yGate`, `a11yHideCommit`,
     `a11yHitTargets`, `attributionBudget`, `attributionReadinessRace`,
     `feedAuditGate`) skipping with reasons per the `a11yGate.test.ts:26`
     policy (skip locally, fail under CI).
   - tally-guard prints the tally and flags cancelled tests — **a cancelled
     test is a failure signal, never a pass** (the false-green family).
   - Expected green baseline once browsers exist: ≈ 889 pass / 0 fail / 4
     historical skips — **re-establish and record the number after installing
     browsers**; do not trust this estimate.
   - **Re-established 2026-12-14 after Chromium install (owner D1-A):**
     `tests=908 pass=904 fail=0 skipped=4 cancelled=0`, exit 0, 824 s (log
     `~/.hermes/profiles/riffle-ops/cache/scratch/riffle-suite-post-chromium-2026-12-14.log`).
     The estimate undershot: +15 tests became runnable (not merely
     un-skipped) and 42 of the 46 baseline skips were browser-gated. The 4
     remaining skips are non-browser policy skips; the fail-vs-skip
     inconsistency below still exists in code but no longer manifests
     locally. **This is the new green baseline.**
4. **`npm run test:coverage`** (floor: `--test-coverage-lines=65`) —
   *measured ✅ 2026-12-14: 70.65 % lines / 74.99 % branch / 75.35 % funcs*
   (+5.65 pts over floor; log
   `~/.hermes/profiles/riffle-ops/cache/scratch/riffle-coverage-2026-12-14.log`,
   coverage table at line 1546). Floor history: 80 → 64 (Dec-6 rebase,
   BUG-2026-12-06T13-30-00Z) → 65 (`a33c01f`, Dec 7). The audit doc's
   "(raised to 80)" parenthetical is stale. The low tail is frontend
   components measured in node without a browser (TopicRow 0.4 %,
   RiffleMediaViewer 0.63 %, LoadingSlide 1.01 %, FeedContainer 2 %) — the
   Dec-6 ratchet order still applies where weak: contentPool → archiveStore →
   preNarrated → sources → instrumented frontend runner. Note the coverage
   pass coexists with `fail=1` (missing browser): the floor checks aggregate
   lines, not per-test browser prereqs.
5. **`npm run deploy:check`** — *measured ✅ "95 files in the server graph,
   all reachable from a runtime dependency."* Knows two cautionary incidents:
   module-scope `import { createServer } from 'vite'` in `server.ts` (vite is a
   devDep) and `firebase-applet-config.json` via `src/services/mediaSuppression.ts`.
   Any new static import of a devDep or a file outside the runtime stage's copy
   paths fails here by design.
6. **`npm run build`** (vite) — *measured ✅ 755 ms → `dist/`* (gitignored).
7. **`npm run a11y:audit`** (`scripts/a11y-audit.sh`) — requires a live server
   on :3000 **and** a browser. Browser prereq ✅ fixed 2026-12-14 (§1);
   still needs a live server on :3000. Exits 0/1/2 with a falsifiable
   contract (0 must be reachable — "harness failure" and "pass" may not look
   identical).
8. **`npm run check`** = lint ∧ typecheck ∧ deploy:check ∧ a11y:audit —
   currently blocked by (2) until the eslint-ignore branch lands, and (7)
   until a server runs on :3000.
9. Post-deploy only: **`bash scripts/run-smoke.sh [url]`** (defaults
   `smoke-checks.yaml`, env `DEPLOY_URL`, `SMOKE_TIMEOUT=30`, `SMOKE_RETRIES=0`;
   sources `scripts/lib/python-env.sh`). CI trap: a stale `DEPLOY_URL` temp
   copy (ci.yml:142-145 family) — always pass the URL explicitly.
10. Network-dependent, not in CI: `npm run deck:e2e`, `npm run measure:dcr`,
    `npm run feed:audit` (impeccable detector pinned 4.11.1),
    `npm run feed:audit:battery` (python3).

## 3. pi.dev + omlx operating notes (v2)

- **Start order:** omlx first (`omlx diagnose` → `omlx serve` or
  `omlx launch pi --model mlx-community/Qwen4-35B-A3B-oQ4e-mtp`), then pi.
  Verify with `curl -s http://127.0.0.1:8000/v1/models` — the id list is the
  contract; on 2026-12-14 it returned exactly the resident oQ4e-mtp model.
  **Lesson (2026-12-14):** when omlx swaps its resident model, pi's
  `defaultModel` + provider registry must be updated in the same breath — a
  stale id fails as an instant 404 in the session file (`stopReason: error`,
  zero tool calls) while the pi process keeps idling, which looks like a
  hang, not a config error.
- **pi config is test-pinned:** `tests/agentGraphSchema.test.ts` pins the pi
  settings/models + review-graph schema. If you change `~/.pi/agent/settings.json`
  (provider, default model, thinking level), that test is the tripwire — run
  it before/after, and never commit secret values from those files.
- **Division of labor (standing rule):** pi inside Rex implements; Hermes
  plans/verifies. `agent_team` under pi-web has the known `--mode` limitation
  (Dec-6 pack; registry bug `2026-12-02T14-10-00Z`).
- **Gemini quota:** pipeline + AI features share one Google quota; 429s are
  expected under load (DC1 caveat). Deterministic gates still run with
  `GEMINI_API_KEY` unset.
- **UI review bar:** user reviews UI changes through headless screenshots
  (390×844) before merge — keep that bar for any research artifact too.

## 4. Known failure points (updated list — what actually bites)

1. **Worktree lint pollution (NEW, biggest local blocker).** `eslint .` scans
   untracked `.worktrees/` copies → 138 phantom errors. Six worktrees
   registered: `backfill-intro-videos` + `t_f4a1bad6` have tips that are
   ancestors of main (stale, safe to fold); `t_b1844611`, `t_cf4aab85`,
   `t_e0c5cd95` (detached), `t_ed7f0eba` are not — but `land-branch.sh`
   **squash-merges**, which breaks ancestry, so "unmerged tip" ≠ "unmerged
   work". Cleanup rule (AGENTS.md): never delete an unmerged branch; fold
   superseded branches with `git merge -s ours` first. All cleanup is
   mutating — owner approval required. Interim check for main-tree cleanliness
   without touching anything:
   `awk '/^\//{f=$0} /  error  /{if (f !~ /\.worktrees/) print f}' <lint-log>` → empty.
2. **Missing browsers — RESOLVED 2026-12-14 (was NEW relative to Dec 6).**
   Two mechanisms (Playwright Chromium; system Chrome/`IMPECCABLE_BROWSER`),
   two different local behaviors (skip-with-reason vs fail-hard). Chromium
   installed via the CI command (owner D1-A); `headless-browser.mjs`
   auto-discovers the cache copy and the suite re-run is green (§2.3). The
   fail-vs-skip policy inconsistency remains a code-level note (02).
   `tests/postDeploySmoke.test.ts` runs in every `npm test` regardless.
3. **A2 family: worktree prerequisites.** A fresh worktree without
   `node_modules`/`.env` symlinks cascades into ~27 test failures and a11y
   harness "failures" that are really missing-instrument errors. Concurrent
   runs also collide on CDP debug ports (9334/9541/9556 family) — never run
   two browser suites at once; never kill a server you didn't start.
4. **Tally-guard contract.** `scripts/lib/tally-guard.mjs` fails the run when
   tests are cancelled/skipped silently. A "green" that hides cancellations is
   the historical false-green; treat any tally line with `cancelled>0` or
   unexpected `skipped` as red until explained.
5. **Render cold disk.** Empty `DATA_DIR` each deploy; 9-topic seed measured
   37.5 s before `listen()` (warm: 0.15 s); `GET /healthz` answers when the
   port opens but `/readyz` reports `db: down` until seeded — probe `/readyz`
   with patience, and `BOOT_STEP_TIMEOUT_MS=45000` bounds boot steps.
6. **TLS/CA trap.** Supabase pooler root CA missing from macOS trust stores →
   `SELF_SIGNED_CERT_IN_CHAIN` → `/readyz` `db: down`. The fix is
   `SQL_SSL_CA` (cert pin), **not** `SQL_SSL=false`.
7. **Rate-limit proxy trap.** `trust proxy` is not set; on Render the LB makes
   all clients share one bucket (false 429s), while trusting XFF blindly would
   let clients spoof around limits. Any change here needs an ADR.
8. **Vendored bigpowers helpers.** The Dec-6 "bp-yaml-set.sh broken (missing
   yaml-tools.py)" note is **stale** — registry records it fixed (script
   tracked and used). Still-open tooling bugs: `docs/countable-story-format.md`
   referenced by five skills but not shipped by bigpowers 2.96.1;
   completeness-critic looks for `active_story:` while the repo writes
   `active_story_id:`; trace-freshness gate demands a stamp no commit can
   carry (high). Only `validate-specs-yaml.sh` and
   `golden-g12-status-consistency.sh` were ever meaningful without vendored
   fixes — re-verify before trusting any vendored script.
9. **Git guards.** Hook blocks direct commits/merges on `main`,
   `git branch -D`, `git restore`, `git clean`. Land with the **repo's**
   `scripts/land-branch.sh` (a copied one ran the default branch's tests).
   Read `CONVENTIONS.md` before any git operation.
10. **Golden baseline missing.** `riffle golden --compare
    config/golden-baseline.json --fail-on-regression` cannot gate until the
    baseline is generated and committed (open since Dec 6).
11. **Suite runtime.** Full suite ≈ 8–13 min on this machine; budget for it
    in any "run the checks" request. `npm test` piped through `tee` masks the
    exit code — read the tally-guard line, never the pipe's exit status.

## 5. Recommended full-local-verification run (copy-paste)

```bash
cd /Users/ashzade/Projects/riffle
npm run typecheck                                   # expect clean
npm run lint 2>&1 | tail -3                         # expect: only .worktrees errors until cleanup
npm test 2>&1 | tee /tmp/suite.log | tail -3        # expect: tally line; read it, not the exit code
npm run test:coverage 2>&1 | tail -5                # expect: ≥65% lines once browsers installed
npm run deploy:check                                # expect: 95 files ok
npm run build                                       # expect: dist/ in <1 s
# browser installed 2026-12-14; after the eslint-ignore branch lands +
# a server runs on :3000:
# npm run check                                     # full combined gate
# with a server on :3000:
# npm run a11y:audit && npm run feed:audit
```

**Owner decisions — status as of 2026-12-14 evening:**
(a) ✅ DONE — Playwright Chromium installed (owner D1-A); suite green
    `908/904/0/4/0`, exit 0.
(b) 🔶 PARTIAL — eslint-ignore landed on `chore/eslint-ignore-worktrees`
 (`c914472`, independently verified: lint exit 0, 0 errors / 52 warnings);
 worktree clean/fold still needs owner + `evidence/` preservation first.
 (c) ❌ OPEN — generate + commit `golden-baseline.json`.