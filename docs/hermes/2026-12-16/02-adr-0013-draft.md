# ADR-0013 (DRAFT) — Topic-selection personalization

> **Note to pi (finalizer):** this draft was staged by riffle-ops (Hermes) from owner-approved rulings — do not re-litigate the decisions. Before writing the final ADR: (1) read `specs/adr/ADR-0012-alternate-reality-games.md` (newest — house format evolves) and `references/adr-template.md`; (2) finalize as `specs/adr/ADR-0013-topic-selection-personalization.md`, title matching the filename stem; (3) re-verify every `file:line` claim against the commit you land on; (4) run the doc edits listed at the bottom in the same commit; (5) gates: `./scripts/validate-specs-yaml.sh` && `./scripts/golden-g12-status-consistency.sh`; (6) stage only files this ADR touches (the tree often carries other agents' WIP).

Status: Accepted | Date: 2026-12-16 | Story: e12 — docs-first landing (no code in this commit) | Supersedes: —

## Context — what was true in the repo when this decision was recorded

- **No user-preference persistence exists.** `src/db/schema.ts` defines no prefs table; the closest signal is `getCategoryAffinity` in `server/userSignals.ts`, keyed by `deviceId`. Onboarding state today is device-local only (`src/services/visitMeta.ts`, `src/services/telemetryService.ts`): the first-visit Row-0 intro card (`src/components/IntroCard.tsx`), never-nag per ADR-0006. No topic selection exists anywhere in the app.
- **The feed path is server-side and index-backed.** `POST /api/feed` (`server.ts` ~1080–1180) → `server/feedEngine.ts` (`buildBatch` → `pickCards` → `decideCardBatch`), served from the in-memory serving index (`server/servingIndex.ts`), gated on active status, ≥5-card deck, and safety verdicts via `evaluateArchiveServability()`. Archive rows hydrate from Postgres (`server/archiveStore.ts:929` `getActiveTopics`, `:1803` `getArchiveStore`); the hot pool lives in `data/contentPool.json` (`server/contentPool.ts:3087` `getCardsInPool`).
- **The taxonomy is canonical and card-bearing.** 9 narrative groups → 59 discovery categories (`src/data/curationConfig.ts:17` `NARRATIVE_GROUPS`, `:110` `DISCOVERY_CATEGORIES`; the ARG category arrived via ADR-0012). Harvest stamps `metadata.narrativeGroup` + `metadata.parentCategory` on cards; the archive stub builder falls back to `parentCategory ?? tags[1] ?? tags[0]`.
- **The serving set was measured on 2026-12-16** (`docs/hermes/2026-12-16/01-serving-set-measurement.md`, method: pool JSON + archive hydrated through the real servability gate, deduped as `buildIndex()` does). Verified figures at `c76cfa5` + local DB: **946 serving cards** (388 hot pool + 558 archive stubs; 1,022 active archive rows, 76 rejected for thin decks, 0 safety rejections). **`LOST_INGENUITY` and `CELESTIAL_ODDITIES` — both added 2026-12-15 via ADR-0010 — have zero active archive rows at all** (harvest has not run for their categories). **30 of 59** sub-topics have ≥1 serving card; median **5** cards per (group, sub-topic) pair; 15 pairs have <5. **718 of 946 (76%)** serving items carry a non-canonical parent category — prefix-stripped names (`Historical mysteries` ×66), source markers (`Wikipedia DYK` ×179), bare group names, article titles, non-taxonomy Wikipedia categories (`Category:Pseudoscience` ×196), and cross-group canonical categories (`Category:Impostors` ×27 on Biographical rows).
- **Inherited figure, superseded:** "pool ~130 cards" (cold-start smoke recorded in `specs/state.yaml`, e11 close) is an unreproducible point-in-time figure; the 2026-12-16 measurement (388 hot-pool cards) is the current verified number. Do not repeat ~130 as policy.
- **Owner review happened against seven mockups** (`docs/assets/onboarding/`: desktop/tablet/mobile picker, card states, editor, end-of-picks, saved drawer) and twelve decisions D1–D12 (`docs/onboarding-topic-selection-plan.md` §6), approved 2026-12-16 ("go with recommendations").
- **Tension this ADR reconciles:** `PRODUCT.md` principle 2 ("friction is the enemy") vs a first-run picker overlay. The owner ruled the overlay acceptable under three conditions: skippable, shown exactly once per device, and the feed is not fetched or rendered until it closes.

## Decision

Ship topic-selection personalization as epic **e12**: a skippable one-time picker overlay (mockup-defined), server-side feed filtering by narrative group with optional refined sub-topics, a post-hoc editor reachable from a top-chrome icon and the Saved drawer, and a strict end-of-picks exhaustion screen. Owner rulings, binding:

- **D1** The seven mocked screens define the flow. **D2** Strict filtering; exhaustion lands on the end-of-picks CTA screen (never a bare empty state). **D3** Prefs persist in localStorage (`riffle:topic_prefs`) for now; the shape stays wire-compatible with a future device-scoped server table. **D4** Deep-link/share-pin requests bypass the filter; "Today's Topic" respects it; related-topic clicks (`?topic=`) are not filter-enforced.
- **D5** Edit entry points: top-chrome icon **and** Saved-drawer "YOUR TOPICS" section, both leading to the editor screen. **D6** Picker cards use a short-label map, not enum names. **D7** Counts are taxonomy-derived (stable); live availability counts on chips are deferred until normalization + harvest land. **D8** Zero-pick CONTINUE stays enabled and means unfiltered (≡ SKIP). **D9** Existing devices are not force-onboarded.
- **D10** PRODUCT.md principle 2 is amended: a skippable, once-per-device onboarding overlay with suppressed feed fetch is accepted friction; the feed is **not** fetched or rendered while any overlay (picker/editor/end-of-picks) is open, and no impressions/seen-IDs are logged for cards the user never saw.
- **D11** Groups with 0 serving cards are hidden from the picker and from end-of-picks quick-add chips (data-driven grid; self-heals once harvest fills them). Filling `LOST_INGENUITY`/`CELESTIAL_ODDITIES` is an owner-triggered ops action, not part of e12.
- **D12** `parentCategory` normalization is its own story (e12s02): mechanical repairs need no ruling; the editorial mapping table (`Category:Pseudoscience` ×196, `Category:Impostors` ×27 cross-group, ARG category names ×4, article-title parents) requires owner approval before any backfill runs.
- **Staleness rules (§5.1 of the plan):** a group whose refined picks equal its full category list is saved as *unrefined* (future categories auto-include); unknown stored names are ignored; if none remain, the group is treated as unrefined.
- **Race rules (§5.2/§5.4):** prefs changes bump a request version, abort in-flight `/api/feed` requests, and discard stale responses; any server-side cache or batch key keyed by selection includes a `topicFilter` fingerprint.

**In scope:**
- Epic e12 stories e12s01–e12s05 (server filtering; parentCategory normalization; client prefs + feed wiring; picker UI; edit flow + end-of-picks + drawer).
- This ADR, the PRODUCT.md principle-2 amendment, the SCOPE bump, and the epic/story specs, landed docs-first before any code.
- Telemetry events `TOPIC_PICKER_SHOWN`, `TOPICS_SAVED`, `FEED_PREFS_OPENED`, `FEED_EXHAUSTED_SHOWN`.

**Out of scope (confirmed as shipped, not modified):**
- Feed ranking/scoring (`buildBatch`/`pickCards` relevance logic) — filtering only, applied before scoring.
- The serving-index gate itself (`evaluateArchiveServability`) — untouched.
- Server-side prefs sync, accounts, cross-device selection (D3 deferral; shape-compatible fast-follow).
- A step-3 onboarding screen (none mocked).
- Deep-link restrictions for filtered users (D4: bypass stays).
- Running harvest to fill the empty groups (ops action, owner-triggered).
- Normalization beyond `parentCategory` metadata (titles/tags hygiene stays as-is).

## Consequences

**What must now be true:**
- Every `/api/feed` consumer can pass a `topicFilter`; filtering happens server-side before scoring, so share previews and future surfaces cannot bypass it by omitting client code.
- Refined picks match only canonical `DISCOVERY_CATEGORIES` names; group-level selection includes all cards of the group regardless of parent canonicality.
- The picker renders exactly once per device (localStorage flag), opens only after the Row-0 intro is dismissed, and no feed fetch or impression logging happens while any overlay is open.
- A filtered feed that exhausts ends on the end-of-picks screen with broaden/edit/show-everything CTAs; quick-add chips only offer groups with ≥1 serving card.
- The serving-set measurement is reproducible: e12s02 promotes it to a repo script and reports before/after normalization.

**What is no longer true:**
- "The feed is unfiltered for everyone" — feeds are now personalizable per device.
- "Row-0 intro cadence applies identically to all feeds" — the cadence keys off served cards, and for filtered feeds the exhaustion screen replaces Row-0 re-entry.
- "Topic affinity is only inferable from behavior" — `getCategoryAffinity` remains a signal, but explicit prefs take precedence when present.

**What is not yet true:**
- Server-side prefs sync (D3 deferral).
- Live availability counts on refine chips (D7-B, deferred).
- Filled `LOST_INGENUITY`/`CELESTIAL_ODDITIES` (pending owner-triggered harvest).
- Normalized `parentCategory` values (pending e12s02 + owner-approved mapping table).

## Alternatives considered

- **Client-only filtering** — share previews, cache warmers, and any future consumer bypass it; impressions/seen-IDs still pollute DCR because the server keeps serving unfiltered. Mechanism of failure: filtering at the edge leaves the serving path unfiltered.
- **Storing "all picked" as an explicit N-name list** — a category added later (ARG, ADR-0012) is silently excluded for those users, and renames leave dangling names. Mechanism of failure: materializing a set as data freezes it against taxonomy growth. (Owner concern #2.)
- **Showing empty groups as selectable** — a user picking them gets an instant end-of-picks screen as their first experience (0 serving cards measured for both ADR-0010 groups). Mechanism of failure: the picker promises content the serving set cannot deliver.
- **Rendering the feed behind the picker** — unfiltered content flashes after CONTINUE, and impressions/seen-IDs are logged for cards the user never saw. Mechanism of failure: fetch is triggered by render, not by user intent. (Owner concern #4.)
- **Strict canonical matching without the normalization story** — 76% of serving content (718/946) becomes unreachable under refined picks. Mechanism of failure: canonical-only matching against a population whose parents are mostly non-canonical.
- **Server-side prefs table now** — adds migration surface before the shape is proven by use. Mechanism of failure: premature persistence layer for a device-local feature. (D3 defers; the shape stays wire-compatible.)

## Doc edits that ship with this ADR

- Correct `PRODUCT.md` principle 2: minimal edit in existing style citing this ADR inline where the corrected fact lives (skippable once-per-device overlay with suppressed feed fetch is accepted friction).
- Grep `docs/` for "58 discovery categories" / "58 categories" and correct every derived doc that inherited the pre-ADR-0012 figure to 59, in the same commit.
- `specs/SCOPE_LATEST.yaml`: bump per house convention (check how prior bumps were made: `git log --oneline -- specs/SCOPE_LATEST.yaml`).
- `specs/agent-locks.yaml`: no lock needed for e12 (checked 2026-12-16: active locks are t_8005c6a8 video-repopulation, e03s03, e04s02 — none touch topic filtering or `parentCategory`); re-check at landing time.