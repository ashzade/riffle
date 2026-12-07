# Hermes research pack — Riffle

Created 2026-12-06 by a Hermes session, grounded in the repo at HEAD `bdc2843`
(branch `chore/wire-semantic-release`, tree carrying uncommitted semantic-release
wiring). No application source was modified.

## Files

| File | What it is |
|---|---|
| `01-build-verification-plan.md` | How to verify the build and run every gate, with the pi.dev + omlx local-agent stack, prerequisites, and known failure points |
| `02-test-edge-case-matrix.md` | Existing suite map, functional flows, boundary inputs, error/auth/network states, and the regression scenarios this repo has actually paid for |
| `03-competitor-feature-ux-research-plan.md` | Competitor angles, feature-gap hypotheses, UX friction points — exact questions and sources, no invented claims |
| `04-documentation-analysis.md` | Re-run 2026-12-06 over `docs/v2/` (11 docs + 8 phase guides): document authority map, six doc-vs-doc/doc-vs-code contradictions with code evidence, pipeline-audit status re-verified against HEAD, stale-number warnings |

## Project understanding summary

**What it is.** Riffle turns Wikipedia articles into swipeable narrative card
decks: a vertical TikTok-style feed of topics, each opening a horizontal deck of
one hook card (≤ ~45 words / 260 chars) plus 5–10 fact cards (160–220 chars,
sentence-boundary splits only) with license-verified archival media;
pipeline-published decks (12–30 target) ride whole via the provenance marker
(ADR-0007). Tagline: "Flip through the odd and wonderful."
Stage: private demo → public beta. North-star metric: **DCR** (Depth Conversion
Rate) — the share of scroll sessions converting to depth exploration, computed
server-side from exactly six events: `DEEP_DIVE_EXPAND`, `GO_DEEPER_OPEN`,
`RELATED_TOPIC_CLICK`, `TOPIC_COMPLETE`, `TOPIC_SAVE`, `SHARE`. `DECK_OPENED` is
a funnel stage only; `CITATION_CLICK` is excluded by decision.

**Core user flows.**
1. Land → instantly scrollable feed. No wall, no sign-up; a silent device
   handshake mints a 365-day anonymous JWT.
2. Swipe a topic → open its deck. Feed prefetches the next batch 3 topics/cards
   ahead so scrolling never blocks.
3. Go deeper without leaving: deep-dive expand, dive deeper (chapter deck),
   related topics, finish the topic, save, share. Leaving for an external source
   does not count as depth.
4. Media renders through an SSRF-guarded proxy with a fallback ladder
   (poster → lead image → gradient plate — never a blank void), a license badge
   and attribution sheet per asset, and a report → blocklist → replacement flow.
5. Share: every topic deep-links as `/?t=<cardId>` with server-rendered OG
   previews; the receiving client reconstructs from the pool with graceful
   fallback; retired topics land on a friendly page, never an error.
6. Return: seen-topic memory and on-device interest signals (thumbs up/down,
   "more/less like this"); bookmarks are a private per-device resource.

**Data/state boundaries.**
- Client: React 19 + Vite 8 + Tailwind v4 SPA (`src/`, `App.tsx` ~60KB). Device-scoped; no accounts in V1.
- Server: Express 4 + tsx (`server.ts` ~76KB + `server/` modules). Telemetry
  queues and analytics rollups are bounded in-memory maps persisted cumulatively
  (`server/analyticsStore.ts:200-232`); there is no metric-definition version, so
  pre/post-change metrics are not comparable (recorded in PRODUCT.md).
- Persistence tiers: PostgreSQL via Drizzle (`src/db/`, optional) → JSON file
  pools in `data/` when `SQL_HOST` is unset (`server/paths.ts`); Firestore only
  for the reported-media blocklist (`server/reportedMediaStore.ts`);
  `data/*Quota.json` tracks external quotas. Never hand-edit `data/` production
  JSON — use pipeline scripts.
- Content supply, two pipelines: the Python `riffle-pipeline/` (uv; Gemini picks
  sentence *indices*, code enforces verbatim spans; 20-article golden set) and
  the server-side sourcing/curator (`server/sourcing/`, `aiCurator.ts`,
  `contentPool.ts` ~132KB). The LLM may only re-rank/label deterministic
  candidates; ungrounded sentences are discarded; without `GEMINI_API_KEY` the
  pipeline is deterministic-only.
- Trust surfaces: license-verified PD/CC media only; one resolved-attribution
  ladder feeds badge and sheet; unrecognised attribution renders "Unknown" with
  "were not stated" — never a permissive claim.

**Build/test setup (pi.dev + omlx).**
- Local agent stack: **pi CLI 1.8.0** (`~/.pi/agent`, schema `pi.dev`) with the
  **omlx 0.8.5** OpenAI-compatible server on `127.0.0.1:8000` (verified running;
  serving `unsloth/Qwen4-35B-A3B-GGUF:UD-Q4_K_M`, vision, qwen-chat-template
  thinking compat). `omlx launch pi` wires pi to the running server. This Hermes
  session itself runs on the same omlx-served model.
- Repo agent definitions: `.pi/agents/` (bp-planner, bp-architect-critic,
  ui-design-critic); `bp-plan-graph.json` / `bp-review-graph.json` are the
  agent_team graphs, pinned to the tool schema by `tests/agentGraphSchema.test.ts`.
  Graphs launch only when the parent session is the pi CLI — under pi-web the
  children die at spawn (`specs/bugs/BUG-2026-12-02T14-10-00Z`); if
  `PI_WEB_HOSTNAME` is set, plan in-parent.
- Gates: preflight = `typecheck && lint && test`; the full battery adds
  `test:coverage` (64% line floor over src/ + server/), `deploy:check` (module
  graph vs Dockerfile), `a11y:audit` (WCAG 2.2 AA reader surface at 390x844,
  exit-code contract 0/1/2), `feed:audit`, `build`. CI
  (`.github/workflows/ci.yml`) runs check → a11y against a live server →
  coverage → deploy:check → build, plus a Python pipeline job
  (`uv sync --frozen`, ruff, pytest) and a post-deploy smoke job.
- Tests: `node --test` via tsx (`scripts/run-tests.sh`), isolated
  `DATA_DIR`/`LOG_DIR` under /tmp, ~75 test files; `tally-guard.mjs` holds the
  reporter's tally to account because `node --test` exits 0 when a test is
  cancelled by its parent (a real defect this guards). Browser-contract suites
  drive real Chromium over CDP and FAIL rather than skip when no browser is found.
- Verified on this machine 2026-12-06: `npm run typecheck` clean (exit 0);
  Node v26.14.0 (engines >= 22.8); Playwright `chromium-1255` present; omlx up on
  :8000. Full `npm test` clean baseline: **669 run / 665 pass / 0 fail / 4 skip,
  exit 0, 781.8s** — long enough that full-suite runs must be background jobs here
  (see the build plan). One load-induced reap-test failure earlier the same day did
  not reproduce on the clean run; details in the build plan.
