# Competitor, Feature & UX Research Plan

Grounded 2026-12-06. Rule for this pack: **questions and sources only — no
invented claims.** Every competitor fact below must be verified against the
named source before it enters any document. PRODUCT.md is explicit that the repo
contains no testimonials, press, traffic numbers, or benchmarks, and that any
specific figure shown must come from live telemetry or be labelled sample/demo.

## 0. What Riffle claims to be (the bar competitors are measured against)

From `PRODUCT.md` / `specs/product/VISION_LATEST.yaml` / `docs/v2/riffle-new-vision.md`:

- Verbatim-sourced, authenticity-gated content (Wikipedia prose, minimal edits,
  myth/disputed labels); license-verified PD/CC media with per-asset attribution.
- Zero ranking weight on dwell time; no outrage content; structural phenomena
  over celebrity chronology; living-people bios excluded (V1).
- Anonymous device-scoped identity; no accounts, no ads profiles; zero friction
  (scrollable on landing).
- Destination, not gateway: dive deeper + related topics keep the reader inside.
- North star: DCR — scroll sessions converting to depth exploration.
- Named risk (vision §8): "other products also turn Wikipedia into a feed" —
  differentiation must be visible, not assumed.

## 0b. What docs/v2/ adds (re-run 2026-12-06 — see 04-documentation-analysis.md)

The research frame below is now anchored in the owner's own written records,
not just PRODUCT.md:

- **The accepted risk register** (`riffle-new-vision.md` §8) — the owner has
  already named the four risks research must serve: (1) hook quality ("if the
  first card and image don't land, nothing else matters… ongoing testing, not
  a one-time design"), (2) content supply (reaching ~1,000 launch-ready topics
  with review capacity), (3) accuracy of surprising material (the more
  surprising the story, the more likely myth/contested — labeling exists for
  this reason), (4) differentiation ("other products also turn Wikipedia into
  a feed. Riffle's edge is the deck format, curation quality and rich per-card
  media, so those must be visibly better"). Every competitor question in §1
  should ladder up to one of these four.
- **The benchmark metric set** (`riffle-new-vision.md` §7) — topic funnel
  (impression → hook viewed 3s → deck opened → deck completed → deeper action),
  D1/D7 return by device, share→link-opened→3-more-topics loop, first-time
  visitor deck-open rate with a stated starting hypothesis of **≥40%**, TTFC
  targets, thumbs-down and media-report per 1,000 views, broken-media share.
  Competitor comparisons should use these shapes; Riffle's own numbers come
  from `/api/telemetry/dcr` + `/api/telemetry/metrics` only (PRODUCT.md rule).
- **Positioning angles from the category record** (`v2-categories.md`) —
  cryptids belong to CULTURAL_LORE not science; two new narrative groups were
  proposed (CRIME_AND_DECEPTION "Crimes, Cons & Cover-ups", DISASTERS_AND_
  FAILURES "Disasters & Near-Misses"); conspiracy theories are deliberately
  skipped as a misinformation risk; crime/biography categories raise
  living-person risk. These are content-positioning choices competitors may
  have made differently — worth checking how rivals handle folklore-vs-science
  framing and true-crime adjacency.
- **Confirmed decisions that constrain research** (`v2-feedback.md`) — Dive
  deeper lives only on the key-takeaways card; sensitive subjects get a
  content note + no graphic imagery (note: the phase docs say hard ban — the
  owner's ruling is one of the open questions in §5); IntroCard is
  first-visit-only; source attribution links stay with zero ranking weight.
  Research should test these choices, not silently assume they are reversible.
- **Pipeline-side supply economics** (`riffle-deck-app-bridge.md`,
  `riffle-deck-pipeline.md` §9) — a deck is roughly 140 model calls; the loop
  budgets `--max-topics` per pass and stops on shared quota failures; §9.4
  thresholds decide whether verbatim-only is starving supply (discard >20%,
  drop >30%, median cards <10, fixable-share >60%). Content-supply research
  (risk 2) should read these numbers before proposing scale strategies.

## 1. Competitor angles (verify each before use)

| Angle | Candidates to check | Exact questions | Sources |
|---|---|---|---|
| Wikipedia-as-feed readers | Wikipedia's own apps/web (Random, "On this day", featured content); WikiWand; WikiAloud-type readers; "Wikipedia feed" apps on App Store / Play Store / APKPure | Do they curate or just render? Do they card-ify? What do they do about hook quality? How do they handle media licensing/attribution visibly? | App Store / Play Store listings + reviews; official product pages; Wikipedia blog/announcements |
| Short-form knowledge / curiosity feeds | TikTok/Reels/Shorts "educational" verticals (as the loop being redirected, not as content competitors); Quora spaces; Reddit r/TodayILearned-style aggregators; curiosity apps (e.g. "Curiosity" variants — search first, do not assume names) | What is the actual swipe→depth conversion mechanic? What do users complain about in reviews (outrage, repeats, clickbait)? | Store listings + recent reviews (sort by recent); app-store review mining for "repeat", "clickbait", "ads" |
| Micro-learning / summary apps | Blinkist, Shortform, Headway, getpocket-style read-later; Duolingo (habit mechanics, not content) | Do they summarise (vs Riffle's verbatim)? What is their retention mechanic? Price points and conversion surfaces? | Official sites; pricing pages; Crunchbase/traction only if disclosed publicly |
| AI-curated reading | AI news/digest products; Perplexity-style discovery; AI Studio-style applets (Riffle's own `.env.example` shows AI Studio heritage) | How do they gate hallucination? Do they show sources per card? What is their fallback when the LLM fails? | Product docs/help pages; model cards; changelogs |
| Archive/media-rich readers | Smithsonian/NASA/LoC collection apps; Archive.org; Google Arts & Culture | How do they surface provenance and licensing? What media-failure UX do they ship? | Official sites; API docs (licensing terms pages) |
| Direct "Wikipedia deck" clones | Search: "Wikipedia cards app", "Wikipedia swipe", "Wikipedia deck" on Product Hunt, GitHub, App Store | Does a literal clone exist? What is its quality bar? | Product Hunt; GitHub search; store search |

**Verification protocol per candidate:** (1) find the official product page;
(2) record one verifiable fact with URL + date; (3) record one user complaint
from a recent review with URL + date; (4) mark anything unverifiable as
"unverified — do not use". No fact enters a doc without (1)-(3).

## 2. High-leverage feature gaps (hypotheses to test, not claims)

Each gap starts from a repo fact, then asks the market question:

1. **Hook quality is the product's front door** (vision §2.1, §8 risk).
   Question: do competitors A/B test first-card imagery/copy? What signals do
   they use? Source: engineering blogs, design case studies, interview posts.
2. **Deck-open discoverability** — vision §7: "If few readers swipe sideways,
   the depth is invisible." Question: what affordances do feed products use to
   signal horizontal depth (peek, parallax, arrow, haptic)? Source: UX teardown
   videos, design-system docs, store screenshots.
3. **Return-loop mechanics without accounts** — Riffle is device-only, no
   notifications in V1 (vision §4 non-goals). Question: what do competitors do
   for day-1/day-7 return without login (widgets, daily topic, email-light)?
   Source: product tours, help centers, changelogs.
4. **Search & collections** — V1 non-goals. Question: at what catalog size do
   users start needing search (vision targets ~1,000 launch topics)? What do
   feed products ship when the pool grows? Source: store reviews asking for
   search; competitor help pages.
5. **Audio/narration** — repo already has `preNarrated.ts` + pre-narrated sources
   plan. Question: do listening modes exist in this category (WikiAloud-type,
   speechify-style)? What is the UX (background play? per-card TTS?)? Source:
   store listings, accessibility docs.
6. **Offline / commute mode** — PRODUCT.md names commute as the primary scene.
   Question: who ships offline decks? What is the sync story without accounts?
   Source: store features lists, App Store "offline" keyword search.
7. **Attribution as a feature, not fine print** — PRODUCT.md principle 3.
   Question: do any competitors make licensing/attribution a visible trust
   surface (badge, sheet, "verified source" label)? Source: product screenshots,
   help pages.
8. **Content-safety labeling** — vision §6.3: sensitive subjects get content
   notes, no graphic imagery. Question: do feed competitors ship content notes?
   What triggers them? Source: help centers, store content-rating docs.

## 3. UX friction points to investigate (repo-grounded starting list)

From `specs/state.yaml`, `specs/bugs/`, `specs/product/SCOPE_LATEST.yaml`,
`PRODUCT.md` — these are measured or logged, not guessed:

1. **Swipe emit gap (e02)** — a swipe once emitted nothing because the emitter
   sat behind a latch; only report-a-broken-media reached DCR. Lesson: every
   gesture affordance needs a telemetry liveness check. Investigate: are there
   other latched emitters? (`scripts/dcr-inflation-measure.mjs` is the harness.)
2. **Report affordance clarity (e03s03)** — sheet promised device-local hide for
   a global write; panel invented a reason; one button had no accessible name.
   Investigate: do users understand what "Report" does now? (private-demo
   feedback is the only source; none is recorded in the repo — PRODUCT.md.)
3. **Accessibility obligations (ADR-0001 gap list)** — eleven obligations the
   feed misses; i02 epics e05-e09 own them (gate, legibility/targets, keyboard
   parity, structure/alternatives, motion). Investigate per-epic status in
   `specs/execution-status.yaml` before claiming anything.
4. **Zoom pinned off** — `BUG-2026-12-01T01-02-42Z` (feed pins zoom off; SC 1.4.4
   Resize Text). Investigate: current viewport meta state.
5. **One-handed use in motion** — PRODUCT.md known need: usable one-handed on a
   phone in motion-friendly contexts (commute), legible in brief glances.
   Investigate: control placement vs thumb zone; text size at glance distance.
6. **Coverage-claim honesty** — end-note copy history (state.yaml copy_fix):
   extraction is lossy by construction. Investigate: do users perceive coverage
   correctly? (demo feedback.)
7. **Media failure UX** — fallback ladder exists (poster → lead → gradient);
   investigate what users see when every rung fails, and whether the gradient
   plate reads as intentional or broken (headless screenshot pass).
8. **Share preview polish** — vision §5.4: previews "checked before launch".
   Investigate: current OG rendering per platform (iMessage, WhatsApp, X,
   Slack) with real shared links.

## 4. Research method (how to execute without inventing)

1. **Telemetry first.** `GET /api/telemetry/dcr` and `GET /api/telemetry/metrics`
   produce real numbers in operation. Any figure quoted in UI or marketing must
   come from these or be labelled sample/demo (PRODUCT.md rule).
2. **Private-demo conversations are the only user feedback that exists** and
   none is recorded in the repo. If the owner shares them, record them into
   `specs/` with date + source; do not paraphrase into "users say".
3. **Competitor facts:** official page + recent review + date, per §1 protocol.
   Store-review mining queries: "repeat", "clickbait", "ads", "login", "slow",
   "offline", "search".
4. **UX teardowns:** headless screenshots at 390x844 (the repo's measurement
   viewport) for Riffle; the same viewport for competitor web views where they
   exist. User reviews UI changes through headless screenshots before merge —
   keep that bar for research artifacts too.
5. **Output locations:** findings go in `specs/` (planning output rule);
   competitor notes that will become product decisions go through the bigpowers
   flow (scope-work → slice-tasks), not straight into code.
6. **Never fabricate:** no testimonials, logos, press, traffic/benchmark numbers,
   pricing, or case studies exist in this repo's world; creating any of them in
   a doc is a PRODUCT.md violation.

## 5. Open questions for the owner (ask before external lookups)

- Which competitors does the owner already consider real? (Names beat my search.)
- Is there a deployment URL with live telemetry I may query for the DCR/metrics
  baseline? (Local file mode has no real numbers.)
- May I run web searches / store-page fetches for §1, or should competitor
  research stay repo-internal for now?
- Are the private-demo feedback conversations available to record into specs/?
- Public-beta timeline: does research need to land before a beta cutoff?
