# Implementation Plan: SmartScroll Recommendation Feed Engine

Implement the feed recommendation engine specified in `docs/feed.md`, combining engagement metrics, time-decay ranking, tiered slot sampling, and category multiplexing into a unified feed architecture.

---

## 1. Architecture & Design Overview

```
                        ┌──────────────────────────────────────────────┐
                        │              Client App (React)              │
                        │  Vertical Scroll Stream + Horizontal Swipes  │
                        └──────────────┬───────────────────▲───────────┘
                                       │                   │
                  POST /api/metrics/event     POST /api/feed (seenIds, limit)
                                       │                   │
                        ┌──────────────▼───────────────────┴───────────┐
                        │             Express Server Backend           │
                        │                                              │
                        │  ┌──────────────────┐  ┌──────────────────┐  │
                        │  │ Metrics Engine   │  │ Curation Pool    │  │
                        │  │ - Impressions    │  │ - 4 Categories   │  │
                        │  │ - Swipes         │  │ - Hook Sections  │  │
                        │  │ - Time-Decay     │  │ - Background Ref │  │
                        │  └────────┬─────────┘  └────────┬─────────┘  │
                        │           │                     │            │
                        │  ┌────────▼─────────────────────▼─────────┐  │
                        │  │ Tiered Slotting Matrix (Slots 1-5, 6+) │  │
                        │  └────────────────────────────────────────┘  │
                        │                         │                    │
                        │  ┌──────────────────────▼─────────────────┐  │
                        │  │ Persistent Store (data/metrics.json)   │  │
                        │  └────────────────────────────────────────┘  │
                        └──────────────────────────────────────────────┘
```

---

## 2. Proposed Changes

### Backend Services (`/server/` & `/server.ts`)

#### [NEW] `server/metricsStore.ts`
- Persistent file-backed storage (`data/metrics.json`) recording:
  - `cardId: { impressions: number, swipes: number, createdAt: string }`
- Engagement score formula:
  $$\text{Engagement Score} = \frac{\text{total\_swipes} + 1}{\text{total\_impressions} + 2}$$
- Time-decay rank formula:
  $$\text{Final Rank Score} = \frac{\text{Engagement Score}}{(\text{Days Since Added} + 1)^{1.2}}$$
- Atomic file writes and thread-safe in-memory cache to ensure speed and data integrity across server reboots.

#### [NEW] `server/contentPool.ts`
- Builds and maintains the curated Wikipedia article card pool from the 4 narrative groups in `docs/mixed-topics.md` (`HISTORICAL_MYSTERY`, `SCIENTIFIC_PHENOMENON`, `BIOGRAPHICAL_INTRIGUE`, `CULTURAL_LORE`).
- Extracts `SmartScrollCard` objects:
  - `id`: SHA-256 hash of `Wikipedia Page Title + Section Index`
  - `title`, `sourceUrl`, `imageUrl`
  - `hookSection: { title, rawText }` matching the 10-word header hook dictionary
  - `facts`: supplementary section facts for horizontal swiping
  - `category`: narrative group
- Background worker populates and replenishes pool with auto-refresh.

#### [NEW] `server/feedEngine.ts`
- Implements the PRD §3.2 slotting matrix:
  - **Slot 1 (Top Tier Anchor)**: Sampled from top 5% of trending pool.
  - **Slot 2 (High-Engagement)**: Sampled from 5%–10% of trending pool.
  - **Slot 3 (Control Infusion)**: Brand-new/unranked item (0 impressions).
  - **Slot 4 (Mid-Tier)**: Sampled from 10%–20% of trending pool.
  - **Slot 5 (Control Infusion)**: Brand-new/unranked item.
  - **Slot 6+ (Category Multiplexing)**: Strict cyclic round-robin across parent categories (`Historical Mystery` $\rightarrow$ `Scientific Phenomenon` $\rightarrow$ `Cultural Lore` $\rightarrow$ `Biographical Intrigue`).
- **Gating Fallback**: If trending pool has fewer than 20 qualified ranked cards, gracefully falls back to randomized round-robin across all 4 categories.
- **Seen Filter**: Drops any `seenIds` supplied in the request.

#### [EDIT] `server.ts`
- Register `POST /api/feed` endpoint accepting `{ curationType, seenIds, limit }` and returning `SmartScrollCard[]`.
- Register `POST /api/metrics/event` endpoint accepting `{ cardId, event: 'impression' | 'swipe' }`.
- Ensure server initialization initializes the metrics store and warms the content pool.

---

### Frontend Feed Client & UI (`/src/`)

#### [NEW] `src/services/feedService.ts`
- Client SDK calling `/api/feed` with accumulated `seenIds` and `curationType`.
- Debounced and batched metric reporting for `impression` and `swipe` events to minimize network overhead.

#### [EDIT] `src/App.tsx` & Feed Components
- Connect the app's vertical feed state to `/api/feed`.
- Maintain all existing UI enhancements:
  - Vertical snap-scrolling between cards.
  - Horizontal swiping into card sections/facts.
  - Ambient image background with 50% contrast overlay.
  - Dynamic responsive text sizing (preventing viewport overflow).
  - "Back to overview" quick navigation.
  - Clean headers (no fact count pills or save buttons as requested).
- Track impression when a card settles into viewport view.
- Track swipe when user opens/swipes horizontal fact cards.

---

## 3. Verification Plan

### Automated Checks
1. `compile_applet`: Verify clean TypeScript compilation across client and server.
2. `lint_applet`: Validate code quality and ensure no broken imports or missing types.

### Functional Verification
1. **API Endpoints**:
   - Send `POST /api/feed` with `{ seenIds: [] }` $\rightarrow$ Verify 200 OK and valid `SmartScrollCard` schema.
   - Verify Slot 1-5 tiering and Slot 6+ category alternating order.
   - Send `POST /api/feed` with `seenIds` $\rightarrow$ Confirm returned cards exclude all previously seen IDs.
2. **Metrics & Decay**:
   - Dispatch simulated `impression` and `swipe` events to `/api/metrics/event`.
   - Verify `data/metrics.json` updates and rankings reflect the formula $(\text{swipes} + 1) / (\text{impressions} + 2) / (\text{days} + 1)^{1.2}$.
3. **UI / UX**:
   - Verify smooth vertical snapping and horizontal fact swipe.
   - Verify dynamic font sizing prevents overflow.
   - Verify background image contrast and legibility.
