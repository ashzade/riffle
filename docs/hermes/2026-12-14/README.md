# Second Product Analysis — 2026-12-14 (v2 pack)

Grounded at `main` @ `d71d259` (release 1.9.0 / PR #13 merged). Every fact
below was re-verified against the live tree on 2026-12-14; nothing is carried
over on memory alone.

## Source-of-truth note (read first)

The task brief referenced `docs/ANALYSIS_REPORT.md` as the record of the first
analysis. **That file does not exist** — confirmed by filename search across the
tree and by git-history search. The first analysis actually lives in two
records, and this pack treats both as prior work:

1. `docs/hermes/01–04` + `README.md` — the 2026-12-06/07 planning pack
   (first versions of the same three artifacts).
2. `docs/AUDIT_REPORT.md` + `docs/AUDIT-RESULTS.md` (+ `AUDIT-CHECKLIST.md`,
   `AUDIT_REPORT_SIMPLIFIED.md`) — the 2026-12-11 twelve-item audit with
   per-item verdicts, re-audited 2026-12-14 at `b54655e`. `AUDIT-RESULTS.md`
   is the authoritative verdict source; `AUDIT_REPORT.md` §5/§6 carry the
   status rows and the QW/SD/DC recommendations.

If a single consolidated `ANALYSIS_REPORT.md` is wanted, it can be generated
from these sources — ask before creating it.

## What this pack is (delta, not rewrite)

| File | Contents |
|---|---|
| `00-project-understanding.md` | Core user flows, data/state boundaries, build/test setup (pi.dev + omlx), verified 2026-12-14 |
| `01-build-verification-plan.md` | v2 of the Dec-6 build plan: current prerequisites, measured gate results, updated failure points |
| `02-test-edge-case-matrix.md` | v2 test matrix: what Dec-6 gaps got addressed, what is still open, new edge cases from post-Dec-6 changes |
| `03-competitor-feature-ux-research-plan.md` | v2 research plan: builds on the completed Dec-11 benchmark; open questions and exact research targets only |
| `04-competitor-research-notes.md` | First-pass competitor findings (WikiScroll ×2, WikiTok, WanderWiki, discovery) — every claim sourced 2026-12-14; feeds 03's question list, proposes nothing |

## Headline deltas since the first analysis (all verified)

- **Prior work is mostly done.** Of the 12 audit items: 8 FIXED, 1 PARTIAL
  (QW1 metrics semantics — needs an owner decision), 1 DECIDED-KEEP (DC3 PNG
  share). QW4/SD3 (sourcing wedge), SD4 (offline), SD1 DCR re-measure, and
  SD5 (A15 notifications) remain open. This pack does **not** re-propose
  anything marked FIXED/DECIDED.
- **Coverage passes:** measured 2026-12-14 at **70.65 % lines** (floor 65,
  +5.65 pts); branch 74.99 %, funcs 75.35 %. Low tail is frontend components
  (see 01 §2.4).
- **Two verified local blockers — both resolved 2026-12-14** (both
  environmental, not code):
  1. `npm run lint` / `npm run check` failed with 138 errors — **all inside
     untracked `.worktrees/` agent copies**. Fixed 2026-12-14 (owner D2-A):
     `.worktrees/**/*` added to eslint ignores on `chore/eslint-ignore-worktrees`
     (`c914472`; independently verified — lint exit 0, 0 errors / 52 warnings,
     pending owner review). Worktree fold/cleanup still awaits owner
     (`evidence/` must be preserved first).
  2. ~~Suite not green locally~~ **Resolved 2026-12-14 (owner D1-A):**
     Playwright Chromium installed (`chromium-1255` + headless shell in
     `~/Library/Caches/ms-playwright`; auto-discovered by
     `scripts/lib/headless-browser.mjs`, no `IMPECCABLE_BROWSER` needed).
     Suite re-run: `tests=908 pass=904 fail=0 skipped=4 cancelled=0`,
     exit 0, 824 s (was `893/842/1/46/4` — the fail, the 4 cancellations,
     and 42 of 46 skips were browser-gap artifacts, exactly as predicted).
- **Doc drift found — fixed 2026-12-14 (owner D3-A) on `docs/fix-stale-claims`
  (`5b71922`; independently verified — 3 files changed, YAML parses, pending
  owner review; one grammar nit flagged at PRODUCT.md:22):**
  `README.md:5,10` and `PRODUCT.md:37,47` still describe the Firestore
  blocklist (migrated to Postgres in `77e444b`, ADR-0008); `PRODUCT.md:22`
  still claims no metric-definition version exists (`METRICS_VERSION=2`
  landed with `9e77585`); `specs/product/GLOSSARY_LATEST.yaml:22` still says
  "zero dwell-time weight" (contradicts ADR-0003: dwell = 0.2, already
  recorded as A8); `src/utils/mediaIdentity.ts:375` has a stale
  "Firestore-safe" comment (source file — rex/pi territory, low priority).
- **Environment moved:** omlx now serves
  `mlx-community/Qwen4-35B-A3B-oQ4e-mtp` (resident; verified via
  `/v1/models` 2026-12-14 — the GGUF quant earlier packs recorded is no
  longer loaded); **pi config repaired the same day** — its `defaultModel`
  and the omlx registry entry pointed at the dead GGUF id, so every pi
  session 404'd at the first model call while the process idled (looked
  like a hang); both now name the resident model (backup:
  `~/.pi/agent/models.json.bak-20261214`). pi is 1.9.0 (Dec 6: 1.8.0);
  node v26.15.0; coverage floor is 65
  (`package.json` `--test-coverage-lines=65`; history: 80 → 64 rebase on
  Dec 6 → 65 via `a33c01f` on Dec 7). The Dec-6 "golden-baseline.json
  missing" delivery gap is **still open** (file absent).
- **Growth state:** SD2 target of 1,000 topics committed; first batch landed
  (+7 → 632 active, 556 servable as of 2026-12-13). Count **articles, not
  rows** — the archive stores a canonical row plus a slug alias per card
  (measured 2026-12-13; see YantrikDB note and `docs/v2/growth-plan-1000-topics.md`).

## Rules this pack follows

- No invented claims: competitor facts, metrics, and user feedback are listed
  as *questions and sources to check*, never as findings (PRODUCT.md
  evidence-absence rule).
- No source-code changes were made. The only writes in this session are these
  six files.
- Mutating follow-ups were executed only under explicit owner approval
  (2026-12-14): browsers installed (D1-A); eslint-ignore and doc-drift fixes
  landed on local branches `chore/eslint-ignore-worktrees` /
  `docs/fix-stale-claims` pending owner review (D2-A/D3-A). Worktree
  clean/fold and `golden-baseline.json` remain open owner decisions.