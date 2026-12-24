# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

Mobile-first by product shape (vertical snap-scroll feed, horizontal swipe decks, touch gestures), with desktop supported (responsive layouts; saved drawer becomes a right slide-over on desktop). No native app in scope.

## Users

- **Primary — "Guilt-Free Reset" scroller:** someone on a 10-minute break (commute, wind-down, work pause) who wants fast intrigue without outrage or brain fog. They arrive with no intent to study; the design must convert passive scrolling into one deliberate deeper action.
- **Secondary — "Lifelong Knowledge Collector":** returns for a continuous, high-context stream of non-trivial historical and scientific narrative.

## Product Purpose

Riffle redirects the infinite-scroll dopamine loop toward low-friction micro-learning. Instead of a social feed, users scroll a vertical TikTok-style feed of **topics** — real historical anomalies, scientific phenomena, biographical intrigue, cultural lore — each rendered as a horizontal deck: one narrative hook card plus 5–10 fact cards, each with archival image or video. Success means a scroll session converts into depth exploration: expanding the deep dive, clicking a related topic, finishing the topic, saving it, or sharing it. Clicking through to an external source does **not** count — leaving for someone else's article is depth we cannot vouch for.

North-star metric: **Depth Conversion Rate (DCR)** — share of active scroll sessions converting to active depth exploration. The converting events are exactly `DEEP_DIVE_EXPAND`, `RELATED_TOPIC_CLICK`, `TOPIC_COMPLETE`, `TOPIC_SAVE` and `SHARE` (`server/telemetryQueue.ts` — the `depthConvertedSessions` conversion set in `enqueueTelemetryEvent`); `CITATION_CLICK` is excluded by decision, and so is `DECK_OPENED` — reading past the hook card is measured as a funnel stage, never credited as depth. `GO_DEEPER_OPEN` was removed with the "Dive deeper" feature (ADR-0016). Computed server-side; exposed at `GET /api/telemetry/dcr` with a metrics dashboard at `GET /api/telemetry/metrics`.

`DECK_OPENED` was, until e02s02, emitted only from a block no live client path could reach, so `deckOpenRate` (`server/analyticsStore.ts:870`) steps up when that lands. Analytics rollups are persisted and cumulative (`server/analyticsStore.ts:200-232`) metric definitions are versioned (`METRICS_VERSION = 2` in `server/analyticsStore.ts`, with `funnelCountersSpanVersions` flagging rollups that span a version boundary), so pre-change and post-change `deckOpenRate` are stamped as spanning versions rather than silently mixed. DCR itself does not move, because deck open never fed it.

## Positioning

A feed a neighboring product could not truthfully copy:

- **Verbatim-sourced, authenticity-gated content.** Card text is unmodified source prose (Wikipedia sections, pre-narrated archive passages) through a strict sanitization pipeline; an optional env-gated LLM curation step selects and orders verbatim candidates strictly by index (never generating or rewriting prose), pairing a curated hook with a complete 3-act arc (`background` → `event` → `outcome`) and sequential local context validation (`ADR-0022`). Failure falls back cleanly to the deterministic pipeline. *(The v1 PRDs' "no generative AI" claim — those docs are since removed from the tree — concerned content authenticity and still holds: generative AI curates but never transforms or rewrites source content.)*
- **Trust guarantees:** license-verified public-domain/CC media only, license badge + visible attribution sheet per asset; strict quality gate and hard 5-fact floor per topic; no living pop celebrities, no stubs, no repeated topics.
- **Optimization ethics:** the feed optimizes for learning value, not time-in-app. Dwell time counts only as *calibrated active reading* — gated on a 3-second hook view and clamped at 45 seconds, so idle time never scores. External source clicks carry a small ranking weight in the quality score only and never count toward DCR — decided in `specs/adr/ADR-0003-ranking-signal-policy.md`.
- **Zero-friction, anonymous identity:** feed is scrollable on landing, no forms or paywall; a silent device handshake mints a 365-day JWT; bookmarks and personalization are device-scoped, no advertising profiles.

## Operating Context

- Current stage: **private demo**. The owner collects feedback directly from a small set of users. Goal of upcoming design work: reach the best possible design before a **public beta**.
- Usage scenes: short opportunistic sessions on a phone (commutes, breaks, wind-downs); desktop visits supported.
- Content pipeline (server-side, factual parts of the product): deterministic sourcing/harvest from Wikipedia and archives (`riffle-pipeline`, `scripts/sourcing-*`), quality scoring (`server/qualityScore.ts`), media resolution through SSRF-guarded proxies, reported-content blocklist in Postgres (`server/reportedMediaStore.ts`, local JSON fallback).

## Capabilities and Constraints

- Feed prefetches the next batch 3 topics/cards ahead; scrolling never blocks.
- Text-only "pacing cards" are a deliberate fallback for facts without media — never a random coin flip.
- Sharing: every topic deep-links as `/?t=<cardId>` with server-rendered Open Graph previews; receiving client reconstructs from the pool with graceful fallback.
- Onboarding: full-screen intro card (first-visit only — never re-shown), swipe-right gesture help, terminal "read today" loading slide. Contextual tips are retired (ADR-0018): the tip UI never shipped and no tip surface is planned.
- Feedback signals: thumbs up/down with optional "more/less like this"; bookmarks are a private per-device resource.
- Deck bounds: hook card ≤ ~45 words / 260 chars; fact cards target 160–220 chars, sentence-boundary splits only; app-chunked decks carry 5–15 fact cards + hook + summary (5 floor, 15 cap — ADR-0022, superseding ADR-0007's 10 cap); pipeline-published decks (12–30 target) ride whole via the provenance marker, exempt from the cap.
- Technical constraints: React 19 + Vite + Tailwind v4 SPA, Express + tsx server, PostgreSQL via Drizzle (optional locally — JSON file pools when `SQL_HOST` unset), Postgres blocklist (local JSON fallback), pino + optional Sentry, Docker/Render deploy.
- Accessibility standard: **WCAG 2.2 Level AA**, scoped to the reader surface, decided in
  `specs/adr/ADR-0001-accessibility-posture.md`. That ADR records the keyboard model as implemented
  and lists the obligations the feed does not yet meet; conformance is not claimed by this brief.

## Brand Commitments

- **Name: Riffle** — binding going forward; "smartscroll" is the retired project name (repo directory is legacy).
- **Tagline:** "Flip through the odd and wonderful." (present in `index.html` metadata; treat as the working tagline.)
- Narrative philosophy is a brand commitment: structural events and phenomena over celebrity chronology; no outrage content.
- The incumbent visual system (Outfit / DM Sans / JetBrains Mono, riffle-green `#1F7A4D` on paper `#F7F5EE`) is **not** a locked commitment — the user is explicitly open to design change. Visual world decisions belong to new-work, not this record.

## Evidence on Hand

- Product documentation describing behavior as implemented: `docs/prd.md` (v2, as-built) and `docs/riffle_prd.md`; supporting docs in `docs/` (feed, media, topic engine, UX/UI fixes).
- Working product at HEAD: runnable dev server (`npm run dev`, port 3000), test suite (`tests/`), telemetry endpoints that produce real DCR data in operation.
- User feedback exists only as informal private-demo conversations — none is recorded in the repo.
- **Absences future work must not fabricate:** no published testimonials, customer logos, press coverage, traffic/benchmark numbers, pricing, or case studies exist. Any specific figure shown in UI or marketing must come from the live telemetry APIs or be clearly labeled as sample/demo data.

## Product Principles

1. **Convert scrolling into depth.** Every design decision is judged against a passive swipe becoming one deliberate deeper action (DCR), not against time-in-app.
2. **Friction is the enemy of the first second.** The feed is scrollable instantly; nothing may stand between landing and content (no walls, no setup, no loading dead-ends). Accepted exception (ADR-0013): the skippable, once-per-device onboarding overlay — while it is open the feed is not fetched or rendered.
3. **Authenticity is the product.** Sourcing, attribution, and license visibility are trust surfaces to design, not fine print to hide.
4. **Rest without regret.** The tone is curiosity and calm — intrigue without outrage, learning without homework feel.
5. **Anonymous by default.** Personalization must feel earned and private; no design may imply account creation or data collection beyond the device.

## Accessibility & Inclusion

The committed standard is **WCAG 2.2 Level AA** on the reader surface — feed, cards, media viewer,
and the overlays a reader can open — as decided in `specs/adr/ADR-0001-accessibility-posture.md`.
The ADR is a decision, not a claim of conformance: it carries the list of success criteria the app
currently misses. Known needs: usable one-handed on a phone in motion-friendly contexts (commute),
and legible in brief glances.
