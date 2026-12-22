# ADR-0019 — YouTube prioritized after Wikimedia; background fetch to the API limit

Status: Accepted | Date: 2026-12-22 | Numbered: 0019 | Story: owner decision recorded in chat 2026-12-22 (riffle-ops; all three decision questions answered by the owner) | Supersedes: — (narrows the Phase 2.3 / 6.0 cascade order in `specs/tech-architecture/media-video-policy.md`; that doc's budget and gate sections remain authoritative except as amended below)

## Context — what was true in the repo when this decision was recorded

- **Cascade order:** all cheap adapters run in parallel first (Wikimedia Commons Tier 1, NASA, Smithsonian, Wikipedia, Openverse, Internet Archive, LoC, museums, Europeana, ESA, GBIF), then YouTube + Pixabay run together as Tier 3 only if no cheap video clears the floor (`server/mediaResolver.ts:363-377`; YouTube adapter `server/mediaSources/youtube.ts:721`, Pixabay `server/mediaSources/pixabay.ts:149`).
- **Budget:** self-imposed `YOUTUBE_DAILY_SEARCH_BUDGET` default 80 searches/day, hard-capped at 100 (`server/mediaSources/youtube.ts:66-70`), split 70% ingest / 30% interactive (`YOUTUBE_INGEST_BUDGET_SHARE`, default 0.7). One `search.list` costs 100 Google quota units, so Google's 10,000-unit/day default permits 100 searches/day — the current cap leaves headroom unused.
- **Background already runs, but only for gaps/weak media:** media-gap pass every 15 min (`MEDIA_GAP_INTERVAL_MIN`, default 15; 12 topics/pass, 12h cooldown, max 4 attempts) and a weak-media upgrade pass every 6h (`MEDIA_UPGRADE_INTERVAL_HOURS`, default 6; `server.ts:434-450`, `server/contentPool.ts:2586`). A topic with a good video is never re-evaluated for a better one.
- **Refresh:** the in-memory resolved-media cache lives 30 min (`server/mediaResolver.ts:344`); after that, a card is only re-resolved when a gap/upgrade pass picks it up.

## Decision

1. **Source order for videos:** Wikimedia Commons first, then YouTube, then all other sources. YouTube is always tried when Wikimedia's video is weak (below the preference floor), not only when Wikimedia has nothing.
2. **Budget:** use the full 100 YouTube searches/day (`YOUTUBE_DAILY_SEARCH_BUDGET` default 100, the existing cap), allocated mostly to background work (ingest share raised from 0.7 to 0.85).
3. **Background coverage:** background passes work continuously until every topic has been evaluated — including periodic re-evaluation of topics that already have a good video — replacing the incumbent only when the new candidate is strictly better.

## Consequences

- `resolveMediaForCard` must run Wikimedia, then YouTube, then the remaining adapters as separate stages (or an equivalent ordered evaluation) instead of one parallel cheap batch followed by a joint YouTube/Pixabay hunt. Image-only resolution is unchanged.
- The YouTube gates (embeddable-only, duration, judge) and the strict-better replacement rule (`isStrictlyBetter`, `server/contentPool.ts:2570`) are preserved; the background passes gain a re-evaluation sweep for already-served topics with a cooldown so a good video is not re-searched every pass.
- Interactive resolves keep their priority floor and the interactive slot; they draw only on the 15% interactive share.

## Alternatives considered

- **Keep the parallel cheap batch, raise only the budget.** Rejected: YouTube would still lose to any mediocre cheap video, which is the rarity the owner reported.
- **YouTube first.** Rejected: Wikimedia Commons is free, quota-free, and CC-licensed; it should stay ahead of a quota-metered API.
- **Only fill gaps / upgrade weak media (status quo).** Rejected by the owner: better videos may appear later for topics that already have an acceptable one.
