# Test & Edge-Case Matrix

Grounded 2026-12-06. Existing suite: ~75 files in `tests/` (node:test via tsx,
`scripts/run-tests.sh`, isolated DATA_DIR/LOG_DIR, tally-guard). Last recorded
full-run state: 667 run / 663 pass / 0 fail / 4 skip (release 1.1.0 record).
Coverage floor: 64% lines over `src/**` + `server/**`.

This matrix is organised as: (A) what already exists, (B) functional flows to
cover/extend, (C) boundary inputs, (D) error/auth/network states, (E) regression
scenarios the repo has actually paid for. New tests must follow develop-tdd
(failing test first) and CONVENTIONS.md defensive categories (timeout, retry,
terminal quota, graceful degradation, rate limit, circuit breaker).

## A. Existing coverage map (do not duplicate; extend)

| Area | Files | Notes |
|---|---|---|
| Feed engine & improvements | `feedImprovements.test.ts`, `phase2-6.test.ts`, `v1Alignment`, `v1Audit`, `v1GapF01-F03`, `regression` | ranking, zero dwell-time weight |
| Deck pipeline (TS side) | `deckPipeline`, `deckRepair`, `deckProseReassembly`, `extractionArtifacts`, `chunkingRules`, `chronologyArc`, `storyCardClamp`, `cardFlow`, `cardChecks` | verbatim spans, chunking |
| Media | `mediaRenderContract`, `mediaGaps`, `mediaSlotInvariants`, `mediaSeedCandidates`, `mediaSemanticJudge`, `factMediaDedupe`, `mediaLicensePolicy`, `mediaAltPolicy`, `mediaReportContract`, `mediaReporting`, `mediaAttributionContract`, `attributionBudget/FixtureReady/ReadinessRace` | render contract drives real Chromium, FAILS not skips |
| A11y (i02 epics) | `a11yGate`, `a11yHitTargets`, `a11ySurface`, `a11yZoom`, `focusContainment`, `headingOutline`, `motionPolicy`, `motionSeam`, `noDragSurface`, `legibilityFloor`, `deckKeyboardInput`, `deckOpenModality` | gate can-fail control pinned |
| Telemetry / DCR | `diveDeeperDcr`, `deckOpenFunnelOnly`, `tallyGuard`, `endOfDeckHonesty` | DCR event set, deck-open = funnel only |
| Security | `ssrfGuard`, `rateLimit`, `auth`, `safetySweep`, `specYamlParses` | private-IP blocking, limiter, device JWT |
| Deploy/ops | `deployImage`, `postDeploySmoke`, `smokeBootBudget`, `headlessBrowserReap`, `landBranchCapsuleArchive`, `executionStatusSeeder`, `storyVerifyBudget`, `agentGraphSchema`, `yamlSetPreservesComments`, `aiCuratorFallback`, `aiModels`, `liveUpgradeQueue` | image graph, boot budget, tooling |
| Sourcing/archive | `sourcing`, `curationConfig`, `archiveStore`, `contentPoolFetch` | pools, curation config |
| Pipeline (Python) | `riffle-pipeline/tests/` — 22 files: api, build, cli, config, curation, deck_models, diagnostics, fetch, genai, golden, judge, lede, loop, metrics, output, plan, prompts, quality, repair, sentences, tracking, validate, wikitext | run with `uv run --frozen pytest -q`, no spaCy |

## B. Functional flows (cover or extend)

1. **Feed assembly** — `POST /api/feed` returns a batch; prefetch 3 topics/cards
   ahead never blocks scroll; variety rule (no 3 same-subject in a row);
   returning-device ordering (new topics first, then regular feed).
2. **Deck open & navigate** — hook card → fact cards → summary; horizontal swipe;
   `DECK_OPENED` is funnel-only and never credited as depth; modality named in
   telemetry (keyboard path distinguishable from pointer).
3. **Depth conversions (the DCR six)** — `DEEP_DIVE_EXPAND`, `GO_DEEPER_OPEN`,
   `RELATED_TOPIC_CLICK`, `TOPIC_COMPLETE`, `TOPIC_SAVE`, `SHARE` each convert;
   `CITATION_CLICK` and `DECK_OPENED` do not. Footer dive-deeper is the moment
   DCR measures (e02s02).
4. **Share deep-link round trip** — `/?t=<cardId>` resolves via
   `GET /api/share/topic`; receiving client reconstructs from pool; retired
   topic lands on friendly page, never error; OG previews render.
5. **Bookmarks** — device JWT required; save/list/delete; private per device
   (one device's token cannot read another's); no-op persistence in file mode.
6. **Telemetry batch ingest** — `POST /api/telemetry/batch` accepts events,
   bounded queue, flush on shutdown (`server/shutdown.ts`).
7. **Media report/replace** — report → blocklist write → replacement sought;
   disclosure copy is the single exported sentence; one tap, no confirmation.
8. **Thumbs signals** — up/down with optional "more/less like this"; feeds
   `thumbsDownAlgorithm` / `userSignals`.
9. **Onboarding** — intro card 14-day return cadence; swipe-right gesture help;
   capped contextual tips; terminal "read today" loading slide.
10. **Admin/curate/refresh** — `ADMIN_API_KEY` bearer; unset ⇒ 503 fail-closed,
    never 401-with-data or open.
11. **Health** — `/healthz` liveness (port open), `/readyz` readiness (DB check).
12. **Graceful shutdown** — SIGTERM/SIGINT flush telemetry + analytics, close
    HTTP server and DB pool.

## C. Boundary inputs

- **Deck bounds** — hook ≤ ~45 words / 260 chars (boundary: exactly 260, 261);
  fact cards target 160–220 chars, sentence-boundary splits only (split point
  mid-word must not happen); app-chunked deck cap 10 facts (11th fact rejected —
  ADR-0007; the old "19" was a phantom cap that never existed in code);
  5-fact floor (4-fact topic must not ship).
- **Verbatim enforcement** — card text unmodified source prose; Gemini returns
  sentence *indices*, never text; out-of-range index, duplicate index,
  non-contiguous span, index into a deleted sentence (repair loop: extend,
  shift, insert, drop).
- **Sentence splitting** — abbreviations (Dr., U.S.), decimals, ellipses, quotes,
  nested punctuation, empty section, section under two passages dropped, Lead
  skipped, maxChapters 40 boundary.
- **Media ladder** — poster → lead image → gradient plate; every rung missing in
  turn; never a blank void; unrelated image never fills a gap (text pacing card
  instead, deterministic — never a random coin flip).
- **Attribution ladder** — recognised licence → badge; unrecognised → "Unknown"
  + "were not stated" (never Public Domain fallthrough); memo recomputes across
  a credit swap; `usingLeadPoster` branch in one place.
- **Feed variety** — 3+ topics same subject area in a row must be rejected;
  era/region/kind mixing.
- **Rate/quotas** — `data/*Quota.json` boundaries; Wikimedia/YouTube quota
  exhaustion → skip source, never break resolution.
- **Batch sizes** — empty batch, 1-item batch, oversized batch, duplicate events
  in one batch, events with unknown types.
- **Time** — session boundaries for DCR windows; `BOOT_STEP_TIMEOUT_MS` (45s
  default) vs 37.5s cold seed; 14-day intro cadence edge (day 13 vs 15).
- **Strings** — empty/whitespace topic titles; RTL/unicode in card text; control
  characters stripped by sanitization; citation-mark removal (`[1]`, `[2]`).

## D. Error / auth / network states

- **Gemini** — 429 is TERMINAL (fail durably into upgrade queue, never retry);
  5xx/transport → retry with backoff; ungrounded sentence → discard; whole-call
  failure → deterministic pipeline fallback (`aiCuratorFallback`); schema-invalid
  JSON → reject, retry, fall back.
- **Wikipedia/media fetches** — every external fetch carries an explicit timeout
  and honors caller signals; 404/410 article → skip; redirect to non-allow-listed
  host → block; private-IP resolution (SSRF guard: 127/8, 10/8, 172.16/12,
  192.168/16, 169.254/16, ::1, fc00::/7, decimal/octal/hex IP encodings, DNS
  rebinding between check and fetch).
- **Auth** — missing/expired/tampered device JWT → 401 on bookmarks; handshake
  mints 365-day token; production boot WITHOUT `JWT_SECRET` fails fast (exit,
  not warn); `ADMIN_API_KEY` unset → admin routes 503.
- **DB** — `SQL_HOST` unset → file mode (bookmarks/telemetry no-op, feed works);
  DB down at `/readyz` → `db: down`, app still serves feed; Supabase pooler
  without `SQL_SSL_CA` → `SELF_SIGNED_CERT_IN_CHAIN` (must not be "fixed" by
  `SQL_SSL=false`).
- **Network mid-flight** — media proxy timeout → fallback ladder; proxy cache
  hit/miss/stale; connection reset during batch → queue survives; SIGTERM during
  ingest → flush completes or bounded loss is logged.
- **Rate limit** — per-`req.ip` buckets; `trust proxy` unset means X-Forwarded-For
  is NOT trusted (spoof must not escape limits); limiter recovery after window.
- **Firestore blocklist** — reported media suppressed for every reader; Firestore
  unreachable → fail-closed or fail-open? (verify current behaviour and pin it
  with a test; do not assume).
- **Circuit breaker** — `brokenYouTubeEmbeds` pattern: session-blacklist
  un-embeddable assets; breaker opens after N failures, half-open recovery.

## E. Regression scenarios (paid for — keep these biting)

1. **Cancelled-test blind spot** — a test cancelled by its parent exits 0;
   `tally-guard.mjs` must fail the run when the tally disagrees. Control: inject
   a cancellation and prove the guard goes red.
2. **Vacuous copy assertion** — honesty-test matcher keyed on a hand-typed
   fragment; after copy change it matched nothing and every "note must be absent"
   assertion passed vacuously. `endNotePattern()` built from the three exported
   strings; hardcoded-copy guard checks each. Control: mutate a copy constant,
   prove the guard fails.
3. **Deck-open credited as depth** — e02: server credited `DECK_OPENED` as depth;
   now funnel-stage only. `deckOpenFunnelOnly` + `diveDeeperDcr` pin it.
4. **Latch-blocked emitter** — e02 measurement: a swipe emitted nothing because
   the emitting block sat behind a latch its callers had already set; only
   report-a-broken-media was a live path into DCR conversion. `measure:dcr`
   harness is the gate.
5. **Report-affordance copy** — e03s03: sheet promised device-local hide for a
   global blocklist write; unavailable panel claimed a reason the reader never
   gave; one button had no accessible name. Seven browser assertions pin the
   copy to the rendered DOM, proven by mutation to fail on softened scope,
   invented reason, renamed selector.
6. **Attribution permissiveness** — e03s02: unseen-licence fallthrough asserted
   Public Domain; badge computed from the card's own file; memo never recomputed
   across a credit swap. Four scenarios now failing-on-defect, then green.
7. **Coverage-claim copy** — "That's every chapter this source gave us" was
   never true (extraction is lossy: maxChapters 40, sections under two passages
   dropped, Lead skipped). `END_NOTE_COVERED` / `END_NOTE_GENERIC` now honest;
   generic runs for failed-extraction / non-Wikipedia decks.
8. **Deploy image graph** — `deploy:check` walks the real module graph; control:
   add a devDependency import at module scope in a server file, prove the check
   fails (it has caught real crashes twice).
9. **a11y gate can-fail** — control 36 was broken at HEAD once (a control that
   cannot see it did not run); battery asserts the gate turns red on an
   introduced violation.
10. **Smoke URL splice** — `run-smoke.sh` takes base_url from the FILE and
    ignores argv; CI splices `DEPLOY_URL` into a temp copy. Passing argv would
    smoke localhost and report green without contacting the deployment.
11. **YAML tooling** — `yaml set` must preserve comments (`yamlSetPreservesComments`);
    mirrors skip missing scripts (`bdc2843`); vendored `bp-yaml-set.sh` /
    `validate-*.sh` still broken here — edit specs YAML directly.
12. **Symlink over scripts/** — git reports symlinked tracked files as deleted;
    never symlink over `scripts/`.

## F. Suggested new tests (gaps noticed while mapping — verify before writing)

- **DCR window/session boundaries** — existing tests pin event membership;
  confirm session-windowing edge cases (event at exactly window edge, clock
  skew, duplicate event ids) are covered; add if not.
- **Feed prefetch under pool exhaustion** — pool smaller than prefetch depth;
  pool empty mid-session; repeating topics must not occur.
- **Concurrent bookmark writes** — two devices, same topic; delete-while-save
  race; file-mode and SQL-mode parity.
- **Share link for a topic retired between save and open** — friendly page path.
- **Telemetry queue overflow** — bounded maps: what happens at cap (drop-oldest?
  reject?) — pin the chosen behaviour.
- **Pipeline: repair-loop termination** — pathological article where no repair
  succeeds; must terminate, not loop (Python side: `test_repair.py` exists —
  check termination case specifically).
- **Golden-set regression** — `riffle golden --compare --fail-on-regression` as
  a CI-able gate for the pipeline (currently manual per README).

Method note: for each new test, first prove it fails on the defect (mutation or
reverted fix), per the repo's own pattern (e03s02/s03 did exactly this). A test
that cannot fail is a control that cannot see it did not run.

## G. From docs/v2/ (re-run 2026-12-06 — see 04-documentation-analysis.md)

**Bridge contract (riffle-deck-app-bridge.md):**
- Import gates: `validation.passed`, attribution present, `language: en`,
  non-empty deck, `cards_final` == cards present; app floor: >= 6 cards, hook
  >= 50 chars, recognised license; then strict fail-closed safety gate.
- Provenance marker `metadata.deckProvenance: 'riffle-pipeline'` is a write
  lock: `POST /api/topics/curate` refuses a marked title with
  `{"queued": false, "reason": "pipeline_deck"}`, and `cleanCard()` skips its
  trim for marked decks. The marker must be honoured in **both** places — it
  was honoured in only one for a day (30-slide deck came back as 10 after a
  restart). Pinned by `pool cleanup keeps a curated deck whole` + deck:e2e.
- Content-hash fast path: id **and** hash must match **and** the pool card must
  hold as many slides as `deckCardFromDocument()` would produce today (the
  Chernobyl counter-example: hash matched, card held 10 of 30 slides).
- Rate-limit buckets (`LIMIT_POLICIES` in server/rateLimit.ts): global 400/min,
  feed 30, eligibility 30, proxy 60, media 90, wikimedia 120, read 180, write
  10, admin 5 — only `/` and `/api/*` are counted (Vite middleware serving
  source modules once made one page load ~100 counted requests). deck:e2e
  replays a pass's worth of requests and fails if the feed refuses mid-pass.
- `POST /api/topics/eligibility` is open to any client with its own budget
  (it was admin-gated → 503 to every browser request ever made → client-side
  discovery never returned a topic). `npm run deck:e2e` checks it answers 200
  with no Authorization header.

**Chunking acceptance cases (chunking-rules.md §D — named regression cases):**
the Wearside Jack fragment; the Tichborne "(13.5 st. 86 kg)" split; the Sheng
Long cards beginning with a stray quote and with ")"; the Firmament card opening
with the orphan scripture citation tail "42.5; Ps.136.6)" (a split inside
"(Isa. 42.5; Ps.136.6)"). Also §B.9: overlapping extractor variants must never
be concatenated into deck text (`reassembleProse()`, `src/utils/cardFlow.ts`);
legacy topics repaired via `npm run deck:repair`.

**Open pipeline-audit items as failing-test candidates (riffle-deck-pipeline-audit.md,
re-verified 2026-12-06 — see 04 §4):**
- P0#3 (OPEN): repair loop bypasses Stage-5 judge vetoes via
  `_corroborated()` / `kept_despite_complaint` — a judge-rejected card can ship
  as "published" when all four repair strategies fail. Test: a deck whose only
  failure is judge-caught and uncorroborated must not publish.
- P0#2 / P1#5-8 (unverified, treat as open): E-LEDE-004 vs E-CARD-901 replay
  contradiction; diagnostics cache key `revision=""`; premature/duplicate
  `deck_outcome` rows under one run_id; dropped-cards index collision
  undercounting `card_drop_rate`; `--since` ignored by `--sample`/`--by`;
  judge prompt over-penalising same-card pronouns in Card 1.
- P0#1 and P0#4 are FIXED in code today (validate.py hard_min/W-CARD-026
  split; v1Alignment typecheck green) — do not re-file them.
- Delivery gap (OPEN): `config/golden-baseline.json` missing — the golden
  compare gate cannot run until it is recorded.

**Doc-vs-code contradictions to pin once the owner rules (04 §3):**
- C1 dwell weight: PRODUCT.md/VISION say zero dwell weight; `qualityScore.ts:74`
  ships `dwell: 0.2` (calibrated active dwell, viewability-gated). Whichever
  policy wins, a test should pin it — today the canonical docs and the code
  disagree.
- C2 sensitive-subject policy: eligibility.ts ships the contentNote tier
  (allowed + non-graphic media); phase_0/2 guardrails say hard ban, no
  exceptions, and phase_7 applied the ban to "Sture Bergwall". **Pinned
  2026-12-07 — owner ruled the tier; see `specs/adr/ADR-0004-sensitive-subject-content-note-tier.md`
  and the supersession banners in phase_0/2/7.**
- C4 intro cadence: code is first-visit-only (App.tsx:143); PRODUCT.md still
  says "14-day return cadence". PRODUCT.md needs the correction, not a test.
