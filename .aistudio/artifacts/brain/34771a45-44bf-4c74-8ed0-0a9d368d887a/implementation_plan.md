# Implementation Plan: Media Pipeline Specification & Hardcoded Topic Clean-Up

Implement the five work items defined in `docs/media-implementation-plan.md` (W1–W5), adjust the YouTube maximum video duration to 10 minutes (600 seconds), remove all hardcoded references to "ghost ships" from the curation engines, replace them with verified high-intrigue history categories, and synchronize `docs/media.md` so every architecture guarantee matches production code.

## User Review & Critical Decisions

> [!IMPORTANT]
> **Confirmed Decisions from Clarifications & Feedback**:
> - **YouTube Max Duration (Revised)**: The maximum length for YouTube Creative Commons videos is set to **10 minutes (600 seconds)** (`YOUTUBE_MAX_DURATION_SEC = 600`) instead of 180 seconds, accommodating richer educational explainers while still filtering out excessively long lectures.
> - **Ghost Ships Removal & Category Replacement**: Remove `Category:Ghost ships` from both backend (`server/contentPool.ts`) and client discovery (`src/services/curationSources.ts`). Replace it with `Category:Unsolved problems in history` and add `Category:Archaeological mysteries` to enrich the Historical Mystery narrative group.
> - **Verified Video Table Policy (W5)**: Discard off-topic video clips (e.g., Coventry Lady Godiva clock for Antikythera, aurora video for Tunguska, CD-ROM review for Voynich). Only retain verified clips that genuinely depict the topic with verified permissive licenses; all other topics gracefully resolve through Tiers 2–4.
> - **Pool Rotation & Scheduled Refresh (W1)**: Implement a 24-hour background interval (`POOL_REFRESH_INTERVAL_HOURS = 24`) that evicts the oldest cards down to 80 before harvesting up to 24 fresh articles (headroom to 120), ensuring true daily variety without unbounded pool growth.

---

## 1. Overview & Core Concept

### What It Does
- **Automated Pool Rotation**: Turns the static content pool into a living 24-hour rolling archive that evicts aged entries and harvests fresh Wikipedia articles.
- **Strict License Enforcement**: Inspects MediaWiki `extmetadata` at ingest time to verify Public Domain / CC0 / CC-BY licensing before accepting any Commons video or image, attaching authentic author and license attributions.
- **10-Minute YouTube Explainer Duration Cap**: Inspects candidate YouTube Creative Commons videos via the Data API duration endpoint, admitting high-quality explainers and mini-documentaries up to 10 minutes while excluding multi-hour lectures.
- **Bulletproof Embed Error Fallback**: Catches cross-origin YouTube player error codes (100 deleted/private, 101/150 embed disabled) via `window` `postMessage` events and instantly transitions to the card's high-resolution thumbnail without breaking user flow.
- **Authentic Curated Media**: Cleans up the hardcoded video table to guarantee zero irrelevant or misleading video pairings.

### Key Value
Maintains uninterrupted visual immersion and encyclopedic trust by guaranteeing that every card delivers verified, licensable, and topical media with graceful fallback.

---

## 2. User Experience & Visual Design

### Key User Flows
1. **Seamless Video Playback (Tiers 1 & 2)**:
   - Direct `.webm`/`.mp4` clips loop seamlessly muted with no pre-roll poster flash.
   - Clean, unboxed text attribution (e.g. `NASA / DSCOVR, Public Domain` or `Jane Doe, CC BY 4.0, via Wikimedia Commons`).
2. **YouTube Fallback with Takedown Shield (Tier 3)**:
   - For topics without direct files, loads an embeddable CC video up to 10 minutes in length.
   - If YouTube rejects embedding (error 101/150) or the video is deleted (error 100), the player immediately swaps to the card's thumbnail image within the session blacklist—no dead black boxes or error screens.
3. **High-Resolution Archival Image & Text Pacing (Tier 4)**:
   - Cards without video render crisp museum scans or archival photography with verified metadata attribution.
   - Text-dominant pacing cards provide cognitive pauses without visual clutter.

### Visual Identity & Theme
- **Theme**: Crisp architectural aesthetic on `#FBFBFB` canvas with dark `#171717` typography.
- **Zero-Pill Discipline**: Metadata, licensing, and category indicators render as clean typography separated by subtle dots (`·`), never enclosed in pill badges or rounded chips.

---

## 3. Key Product Decisions & Trade-Offs

### Decision 1: Evict-Oldest Strategy for 24-Hour Rotation (W1)
- **Chosen Approach**: When the pool is refreshed, `evictOldest(POOL_SIZE_MIN)` splices the cards with the earliest `addedAt` timestamp down to 80, allowing up to 24 fresh cards to be harvested up to `POOL_SIZE_MAX = 120`. Post-harvest safety trimming (`trimPool`) also removes oldest cards rather than tail elements.
- **Why**: Keeps the active feed pool fresh and dynamic across multiple days while bounding memory and disk usage.
- **Alternative Considered**: Emptying the pool completely on refresh—rejected because it would cause cold-start latency and drop active user sessions.

### Decision 2: Per-File Extmetadata License Verification (W2)
- **Chosen Approach**: Request `iiprop=url|size|extmetadata` in Commons video and image searches. Validate candidate files against `PERMISSIVE_LICENSE = /public domain|cc0|cc by(-sa)?/i`. Reject non-permissive/copyrighted files; format attribution with artist and license name.
- **Why**: Protects copyright integrity and fulfills the core PRD promise of verified open-access licensing.

### Decision 3: 10-Minute Duration Cap for YouTube (W3)
- **Chosen Approach**: After receiving candidate video IDs from YouTube search, batch-query `videos?part=duration` and parse ISO-8601 duration strings (`PT#M#S`). Enforce `YOUTUBE_MAX_DURATION_SEC = 600` (10 minutes). Drop any candidate exceeding 10 minutes and fall back to Tier 4 image.
- **Why**: Accommodates comprehensive documentary explainers without allowing 45-minute or multi-hour academic recordings.

### Decision 4: Cross-Origin PostMessage Error Listener (W4)
- **Chosen Approach**: Listen for YouTube IFrame `onError` events via `window.addEventListener('message')` from `https://www.youtube.com`. Blacklist failed video URLs in a session-level `Set<string>` and swap state to thumbnail fallback.
- **Why**: Operates cleanly without importing heavy external IFrame API scripts.

### Decision 5: Purging Off-Topic Video Assignments & "Ghost Ships" (W5 & Clean-Up)
- **Chosen Approach**: Delete Lady Godiva clock, Aurora, and CD-ROM review from `VERIFIED_TOPIC_VIDEOS`. Retain verified Moon phases video. Remove `Category:Ghost ships` from discovery definitions in `server/contentPool.ts` and `src/services/curationSources.ts`, adding `Category:Unsolved problems in history` and `Category:Archaeological mysteries`.

---

## 4. Technical Architecture & Data Strategy

### System Flow Diagram

```
┌────────────────────────────────────────────────────────────────────────┐
│                   MEDIA RESOLUTION & LIFECYCLE                         │
├────────────────────────────────────────────────────────────────────────┤
│                                                                        │
│  [Wikipedia Section Harvest]                                           │
│         │                                                              │
│         ▼                                                              │
│  resolveMediaForCard(title, section)                                   │
│         │                                                              │
│         ├──► [Tier 1] VERIFIED_TOPIC_VIDEOS (Authentic matches only)   │
│         │       └─ Found? ──► Return direct WebM/MP4 + Real License    │
│         │                                                              │
│         ├──► [Tier 2] Wikimedia Commons Video Search                   │
│         │       └─ iiprop=extmetadata ──► Permissive? ──► Direct File  │
│         │                                                              │
│         ├──► [Tier 3] NASA Images API (Space-gated keywords)           │
│         │       └─ Valid space video? ──► Return direct MP4            │
│         │                                                              │
│         ├──► [Tier 3b] YouTube CC Search (if API key present)          │
│         │       └─ Batch videos?part=duration ──► <= 10m? ──► Embed    │
│         │                                                              │
│         └──► [Tier 4] Wikimedia Commons Image Fallback                 │
│                 └─ iiprop=extmetadata ──► Verified License Image       │
│                                                                        │
├────────────────────────────────────────────────────────────────────────┤
│                   CLIENT RUNTIME & ERROR HANDLING                      │
│                                                                        │
│  SmartScrollMediaViewer.tsx                                            │
│         ├── Direct Video: <video autoPlay muted loop playsInline>      │
│         └── YouTube Embed: <iframe>                                    │
│                 │                                                      │
│                 └─ window.onmessage (onError: 100, 101, 150)           │
│                         │                                              │
│                         ▼                                              │
│                 brokenEmbeds.add(url) ──► Render <img> fallback        │
│                                                                        │
└────────────────────────────────────────────────────────────────────────┘
```

### Execution Steps (Ordered Sequence)

1. **Step 1: W2 — Per-File Commons License Verification** (`server/mediaResolver.ts`):
   - Add `commonsLicense` helper with `PERMISSIVE_LICENSE` regex.
   - Update `commonsVideoSearch` and `commonsImageSearch` to request `iiprop=url|size|extmetadata`.
   - Skip non-permissive candidates and format granular artist/license attribution strings.
2. **Step 2: W3 — YouTube Duration Cap (10 Minutes)** (`server/mediaResolver.ts`):
   - Add `parseIso8601Duration` helper and `YOUTUBE_MAX_DURATION_SEC = 600`.
   - Add secondary `videos?part=duration` lookup and filter candidates over 600s.
3. **Step 3: W5 & Clean-Up — Verified Videos Table & Ghost Ships Removal**:
   - Clean `VERIFIED_TOPIC_VIDEOS` in `server/mediaResolver.ts`: remove inaccurate clips (Antikythera clock, Tunguska aurora, Voynich CD-ROM); retain authentic Moon phases video.
   - Replace `Category:Ghost ships` in `server/contentPool.ts` and `src/services/curationSources.ts` with `Category:Unsolved problems in history` and `Category:Archaeological mysteries`.
   - Reset `data/contentPool.json` to purge old ghost ship cards and regenerate with fresh categories.
4. **Step 4: W1 — Content Pool Rotation & Background Refresh Timer**:
   - In `server/contentPool.ts`, implement `evictOldest(targetSize)` and update `refreshContentPool()` to evict down to 80 before harvesting up to 24 new cards.
   - Fix `trimPool()` to remove the card with the earliest `addedAt` timestamp.
   - In `server/server.ts`, add scheduled `setInterval` using `POOL_REFRESH_INTERVAL_HOURS = 24`.
5. **Step 5: W4 — Client YouTube Error Handling**:
   - In `src/components/media/SmartScrollMediaViewer.tsx`, add session-level `brokenEmbeds` Set.
   - Add `window.addEventListener('message')` listener for YouTube `onError` codes (100, 101, 150).
   - Render fallback image (`videoThumbnailUrl` -> `imageUrl` -> gradient) on failure.
6. **Step 6: Documentation Synchronization (`docs/media.md`)**:
   - Update §1, §3, §4 (with 10-minute duration cap note), and retire §6 gaps (1, 2, 3, 4, 7, 8) as closed with traceable code notes.
7. **Step 7: Verification & Build**:
   - Run `npm run lint` (`tsc --noEmit`) and `compile_applet`.
   - Smoke test `/api/feed`, `/api/feed/refresh`, and verify clean compilation.
