# 00 — Project Understanding (verified 2026-12-14)

Riffle turns Wikipedia articles into swipeable narrative card decks: a
mobile-first vertical snap-scroll feed of topics, each topic a horizontal
deck (one hook card + 5–10 fact cards; pipeline-published decks ride whole at
12–30 via a provenance marker, ADR-0007). North-star metric: **DCR** — the
share of scroll sessions converting to one deliberate depth action
(`DEEP_DIVE_EXPAND`, `GO_DEEPER_OPEN`, `RELATED_TOPIC_CLICK`,
`TOPIC_COMPLETE`, `TOPIC_SAVE`, `SHARE`; `CITATION_CLICK` and `DECK_OPENED`
excluded by decision — PRODUCT.md:20, `server/telemetryQueue.ts:339-347`).
Stage: private demo → public beta. Tagline: "Flip through the odd and
wonderful."

## Core user flows

1. **Land → scroll.** Feed is scrollable on landing (friction-is-the-enemy
   principle); next batch prefetched 3 topics/cards ahead. A silent device
   handshake mints a 365-day anonymous JWT; first visit shows a full-screen
   intro card (never re-shown) + swipe-right gesture help.
2. **Hook → deck.** Vertical feed card = narrative hook (≤ ~45 words / 260
   chars). Horizontal swipe opens the deck: fact cards (160–220 chars,
   sentence-boundary splits), archival image or video, license badge +
   per-asset attribution sheet. Media failure falls back
   poster → lead image → gradient plate (never a random coin flip; text-only
   pacing cards are deliberate).
3. **Depth actions (DCR converters).** Deep-dive expand, dive-deeper chapter
   deck, related topic, topic complete, save (bookmark), share. External
   citation clicks do **not** count as depth. Sharing deep-links `/?t=<cardId>`
   with server-rendered Open Graph previews; receivers reconstruct from the
   pool with graceful fallback.
4. **Feedback signals.** Thumbs up/down with optional "more/less like this";
   report-a-broken-media (`POST /api/report` is the single write path into
   the Postgres blocklist, ADR-0008); device-scoped bookmarks are private.
5. **Return.** Device-only identity, no accounts. (Notifications are a V1
   non-goal in PRODUCT.md — the SD5/A15 tension with "calm return loop" is an
   open owner decision, not a gap this pack assumes away.)

## Data / state boundaries

| Boundary | Mechanism | Notes |
|---|---|---|
| Primary DB | PostgreSQL via Drizzle (`src/db/`) | Optional locally: without `SQL_HOST` the DB layer disables itself → file-backed mode; bookmarks/telemetry persistence no-op, feed + media still work |
| Topic pools | JSON files in `DATA_DIR` | Ephemeral on Render (cold disk; seeding 9 built-ins measured 37.5 s before `listen()`) |
| Archive DB | Postgres `topics` + `topic_cards` | Doubles as topic-card store. **Count articles, not rows**: `syncCardsToDatabase` writes a canonical row + a slugified alias per card (alias later retired as `duplicate_of_<canonical>`). Baseline 2026-12-13: 625 active / 1,251 total / 549 servable; committed target 1,000; first growth batch +7 → 632 active. `topics.word_count` is the **hook** length, not article length |
| Growth engine | `refreshContentPool` (`server/contentPool.ts` ~L1823) | `TARGET_NEW_CARDS=36`/24 h, `PER_GROUP_CAP=9`, per-category continue tokens; pre-narrated DYK/APOD/DPLA on a 6 h clock. Measured utilization ~23 % (Dec 13) |
| Reported media | Postgres blocklist (`reported_media`) | Migrated off Firestore in `77e444b` (ADR-0008); `DISABLE_REMOTE_FIRESTORE_SYNC=1` survives only as a documented legacy kill-switch name |
| Telemetry | `server/telemetryQueue.ts` → `analyticsStore.ts` | Cumulative rollups; `METRICS_VERSION=2` exists for re-reading across definition changes; admin-gated `/api/telemetry/metrics`, `/api/telemetry/dcr` |
| Auth | Anonymous device JWT (`server/auth.ts`) | `JWT_SECRET` required in prod (fail-fast); bookmarks keyed off the verified JWT |
| Admin surface | `ADMIN_API_KEY` middleware | Unset ⇒ admin endpoints fail closed (503). Gated GETs pinned by `tests/adminGetGate.test.ts`; `/api/reported-media` is a deliberate public exception |
| Config | `.env` (5,594 B present locally) | ~17 consumed-but-undocumented knobs remain an open "operator surface" story (DC5 follow-on); prod boot fail-fasts on missing `JWT_SECRET`; `BOOT_STEP_TIMEOUT_MS` default 45 000 |

## Build / test setup — pi.dev + omlx (verified today)

**Toolchain:** node v26.15.0 (engines ≥ 22.8.0), npm 11.21.3, `node_modules`
installed (517 pkgs), **pi 1.9.0** (`/opt/homebrew/bin/pi`), **omlx serving
`mlx-community/Qwen4-35B-A3B-oQ4e-mtp`** (resident) at
`http://127.0.0.1:8000/v1` — verified via `/v1/models` 2026-12-14; the GGUF
quant earlier packs recorded is no longer loaded and pi's config was repaired
the same day (its default model 404'd against omlx), port 3000 free.
`riffle-pipeline` runs off a uv-managed venv; `scripts/run-smoke.sh` and
`feed:audit:battery` need python3.

**Gate ladder (measured results today, `main` @ `d71d259`):**

| Gate | Command | Today |
|---|---|---|
| Typecheck | `npm run typecheck` (`tsc --noEmit`) | ✅ clean |
| Lint | `npm run lint` (`eslint .`) | ❌ 138 errors / 370 warnings — **all 138 errors are in untracked `.worktrees/` copies**; main tree = 0 errors / 52 warnings (≈ baseline) |
| Test suite | `npm test` (`bash scripts/run-tests.sh`, globs `tests/*.test.ts` only) | ✅ post-Chromium (2026-12-14): `tests=908 pass=904 fail=0 skipped=4 cancelled=0`, exit 0, 824 s. Pre-install baseline `893/842/1/46/4` — the fail/cancels/42 skips were browser-gap artifacts |
| Coverage | `npm run test:coverage` (floor **65** lines) | ✅ **70.65 % lines** / 74.99 % branch / 75.35 % funcs (+5.65 pts over floor); frontend components are the low tail (TopicRow 0.4 %, RiffleMediaViewer 0.63 %) |
| Deploy image check | `npm run deploy:check` | ✅ 95 server-graph files, all reachable from runtime deps |
| A11y audit | `npm run a11y:audit` / `scripts/a11y-audit.sh` | browser prereq ✅ installed 2026-12-14; still needs live server on :3000 |
| Build | `npm run build` (vite) | ✅ 755 ms → `dist/` |
| Combined | `npm run check` (lint ∧ typecheck ∧ deploy:check ∧ a11y:audit) | ❌ blocked by lint until `c914472` is reviewed/merged + a11y's live-server prereq |

**Two distinct browser mechanisms** (Playwright Chromium now installed; system Chrome still absent):
1. Playwright Chromium — the a11y/feed/attribution gates
   (`scripts/lib/headless-browser.mjs` discovers it; CI installs it with
   `npx playwright@1 install --with-deps chromium`, `ci.yml:43-44`). Missing
   ⇒ 6 browser-gated test files skip with a reason (46 tests) by design
   (`tests/a11yGate.test.ts:26`: skip locally, fail under CI).
2. System Chrome / `IMPECCABLE_BROWSER` — the impeccable contrast-oracle
   tests. Missing ⇒ `tests/a11yOracleCoverage.test.ts` **fails hard**
   ("no Chromium browser found") and `tests/headlessBrowserReap.test.ts`
   fails ("harness died before announcing a browser"). This fail-vs-skip
   split is itself a documented inconsistency (see 02).

**Resolution (2026-12-14, owner-approved D1-A):** `npx playwright@1 install
chromium` put `chromium-1255` + `chromium_headless_shell-1255` in
`~/Library/Caches/ms-playwright`; `headless-browser.mjs` auto-discovers it
(macOS cache walk), so no `IMPECCABLE_BROWSER` override is needed. Suite
re-run is green (`908/904/0/4/0`, exit 0); the oracle tests now run real
browser work (17–18 s each).

**pi.dev + omlx working pattern** (updated 2026-12-14): omlx serves the
resident model (`omlx serve` / `omlx launch pi --model <id>`; verify with
`curl -s http://127.0.0.1:8000/v1/models`); pi 1.9.0's
`~/.pi/agent/settings.json` now reads `defaultProvider: omlx` +
`defaultModel: mlx-community/Qwen4-35B-A3B-oQ4e-mtp`, and the omlx provider
registry in `models.json` lists the same id — repaired 2026-12-14 after the
stale GGUF id made every pi session 404 at the first model call (failure mode
is instant: session file shows `errorMessage: 404 … not found`, zero tool
calls, process idles). **Re-check `/v1/models` against `defaultModel` before
relying on a default**; pi config + review graphs are pinned by
`tests/agentGraphSchema.test.ts`; the impeccable detector is pinned at 4.11.1
(feed-audit baseline). Implementation work is handed to **rex running pi**
(standing rule: Hermes plans, never implements code).

## What changed since the first analysis (post-Dec-6 code delta)

`b54655e..HEAD`: 12 files, +1,308/−19 — `scripts/backfillIntroVideos.ts` +
`tests/backfillIntroVideos.test.ts` (+439), `tests/youtubeStatusGates.test.ts`
(+206), `specs/tech-architecture/media-video-policy.md` (+75), release 1.9.0
(PR #13). Active story: `e11s01` — hard duration cap at the choke point +
adapter duties (R1–R4 of the media-video policy). The Dec-11 audit's 22 cited
commits were re-verified as ancestors of main on 2026-12-14; no verdict
changed.