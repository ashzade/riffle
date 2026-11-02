# SmartScroll: Topic-Specific Mixed Media Architecture & YouTube CC Fallback

Integrate multi-tier mixed media with strict topic-specific relevance. Direct video files are sourced from Wikimedia Commons and NASA only when high-relevance matches exist; otherwise, the engine queries the YouTube Data API v3 for Creative Commons short explainers, or displays the topic's authentic high-resolution imagery—strictly avoiding generic fallback videos.

## User Review & Critical Decisions

> [!IMPORTANT]
> **Strict Topic-Specific Relevance**: In accordance with your instruction, generic placeholder videos (e.g. a generic space loop playing for an unrelated astronomy article) are strictly forbidden. If an article does not have an exact or high-confidence relevant video from Wikimedia Commons or NASA, the pipeline falls back to the **YouTube Data API v3** for Creative Commons short explainers. If no relevant video exists across any tier, the card renders as a high-resolution image card or text-dominant card using its authentic Wikipedia archival imagery.

- **Confirmed Decision 1 (High-Relevancy Sourcing Hierarchy)**:
  1. *Tier 1 (Direct Wikimedia Commons)*: Exact topic-specific video files (`.webm`/`.mp4`) matching article title/entities.
  2. *Tier 2 (Direct NASA Video Library)*: Exact topic-specific space/astronomy footage (e.g. Apollo, Mars rover, Hubble/James Webb).
  3. *Tier 3 (YouTube Data API v3 CC Fallback)*: Sourced via `videoLicense=creativeCommon&videoEmbeddable=true&videoDuration=short&q={articleTitle}` using the configured `YOUTUBE_API_KEY`.
  4. *Tier 4 (Authentic High-Res Image)*: If no verified topic-specific video exists, render authentic Wikipedia archival image instead of a generic video.
- **Confirmed Decision 2 (Preserving Feed & Recommendation Logic)**: Feed recommendation scoring (Laplace smoothing, time decay, deduplication, and slotting) remains completely independent and untouched. Media is resolved as an attribute per card.
- **Confirmed Decision 3 (Seamless UX Standards)**: Inline autoplay muted looping for direct videos; responsive embed with sound/playback toggle for YouTube CC clips; smooth image poster fallback.

---

## 1. Overview & Core Concept

### What It Does
Transforms SmartScroll into an authentic visual micro-learning feed where every video is directly and demonstrably tied to the specific article being read.
- **Direct Video Matches**: Authentic historical artifacts in motion, specific NASA mission recordings, or scientific demonstrations.
- **YouTube CC Explainer Fallback**: Short-form Creative Commons documentary and educational clips directly discussing the subject.
- **High-Res Imagery Baseline**: Articles without relevant video material maintain visual integrity with crisp museum artifact scans and photography.

### Key Value
Eliminates cognitive dissonance caused by unrelated generic stock/loop footage, delivering genuine educational value and visual intrigue tailored specifically to each topic.

---

## 2. User Experience & Visual Design

### Key User Flows
1. **Direct Video Card**:
   - Card displays an inline `<video>` element with seamless muted looping and tap-to-toggle audio/playback.
   - Attribution bar indicates the exact archive source (e.g., `NASA Jet Propulsion Laboratory · Public Domain` or `Wikimedia Commons · CC BY-SA`).
2. **YouTube CC Card (Tier 3 Fallback)**:
   - Card renders an inline responsive YouTube player configured with muted autoplay parameters (`autoplay=1&mute=1&loop=1&controls=0&modestbranding=1&rel=0`).
   - Attribution shows the YouTube channel creator and Creative Commons attribution.
   - Safeguards: If video embedding is restricted (error 101/150) or unavailable, it instantly switches to the high-res Wikipedia poster image without breaking the card.
3. **High-Res Image Card**:
   - For articles without high-relevance video, displays the framed archival image container with smooth fade-in and CC license attribution.
4. **Text-Dominant Pacing Card**:
   - Rendered with bold editorial typography over the translucent archival background wash, providing cognitive breathing room without empty space.

### Visual Identity & Theme
- **Theme**: Clean editorial aesthetic with off-white `#FBFBFB` canvas and neutral borders.
- **Framed Media Container**: 16/10 aspect ratio (`max-h-[36dvh]`) with rounded corners (`rounded-2xl`).
- **Interactive Badges**: Non-intrusive floating sound/playback status badge in the upper corner with animated toast on tap ("Sound On", "Muted", "Paused").

---

## 3. Key Product Decisions & Trade-Offs

### Decision 1: Topic-Specific Precision vs. Artificial 50% Video Quota
- **Chosen Approach**: Media is resolved based on genuine relevance. Direct Wikimedia/NASA matches are checked first; if none exist, YouTube Data API v3 queries for Creative Commons explainers; if no video exists, it presents as an image card.
- **Why**: Displaying unrelated generic video damages user trust and undermines the educational mission.
- **Alternative Considered**: Forcing a generic space loop on all science articles—rejected per user feedback.

### Decision 2: YouTube API Integration & Key Handling
- **Chosen Approach**: Use `process.env.YOUTUBE_API_KEY` server-side in `server/mediaResolver.ts` to query the YouTube Data API v3 search endpoint with `videoLicense=creativeCommon`, `videoEmbeddable=true`, and `videoDuration=short`.
- **Why**: Keeps API keys secure on the server, caches results with the card data, and avoids client-side quota leaks.

### Decision 3: Error & Takedown Handling
- **Chosen Approach**: Client-side player error listeners for YouTube (errors 100, 101, 150) instantly fall back to the article's Wikipedia thumbnail without crashing or showing broken player chrome.

---

## 4. Technical Architecture & Data Strategy

### Sourcing & Resolution Flow Diagram

```
┌────────────────────────────────────────────────────────────────────────┐
│                   Topic-Specific Media Pipeline                        │
└───────────────────────────────────┬────────────────────────────────────┘
                                    │
                         Article Ingested / Selected
                                    │
                                    v
     ┌──────────────────────────────────────────────────────────────┐
     │ Step 1: Wikimedia Commons / Wikidata (P10 / Category Match)  │
     │ Query: Specific page title / entity for video files          │
     └──────────────────────────────┬───────────────────────────────┘
                                    │
                        [Direct Video Match?]
                         /               \
                       YES                NO
                       /                    \
                      v                      v
        ┌─────────────────────────┐  ┌──────────────────────────────┐
        │ Tier 1: Direct .webm    │  │ Step 2: NASA API (Science)   │
        │ Stream (Wikimedia)      │  │ Query: Specific mission/term │
        └─────────────────────────┘  └──────────────┬───────────────┘
                                                    │
                                        [NASA Specific Match?]
                                         /               \
                                       YES                NO
                                       /                    \
                                      v                      v
                        ┌─────────────────────────┐  ┌──────────────────────────────┐
                        │ Tier 2: Direct .mp4     │  │ Step 3: YouTube CC Search    │
                        │ Stream (NASA Library)   │  │ Query: q={title}&key={KEY}   │
                        └─────────────────────────┘  └──────────────┬───────────────┘
                                                                    │
                                                        [YouTube CC Match?]
                                                         /               \
                                                       YES                NO
                                                       /                    \
                                                      v                      v
                                        ┌─────────────────────────┐  ┌─────────────────────────┐
                                        │ Tier 3: YouTube Player  │  │ Tier 4: Authentic       │
                                        │ (CC-BY Short Embed)     │  │ High-Res Wikipedia Image│
                                        └─────────────────────────┘  └─────────────────────────┘
```

### Data Models

```typescript
export type SmartScrollMediaType = 'video' | 'image' | 'text_dominant';
export type SmartScrollMediaTier = 1 | 2 | 3;

export interface SmartScrollCard {
  id: string;
  title: string;
  sourceUrl: string;
  imageUrl?: string;
  mediaType: SmartScrollMediaType;
  mediaTier?: SmartScrollMediaTier;
  mediaSource?: string;
  videoUrl?: string;          // Direct .mp4 or .webm stream URL (Tiers 1 & 2)
  videoThumbnailUrl?: string; // Poster frame
  youtubeVideoId?: string;    // YouTube Video ID (Tier 3)
  hookSection: SmartScrollHookSection;
  metadata: SmartScrollCardMetadata;
  facts: SmartScrollFact[];
  leadAttribution?: string;
  focusTag?: string;
  citationsCount?: number;
  globalDailyReaders?: number;
}
```

### Step-by-Step Implementation Sequence

1. **Media Resolver (`server/mediaResolver.ts`)**:
   - Implement `searchWikimediaVideo(title)`: Checks Commons for video files matching the specific title.
   - Implement `searchNasaVideo(title)`: Searches NASA Image & Video Library for exact topic matches.
   - Implement `searchYouTubeCreativeCommons(title)`: Queries `https://www.googleapis.com/youtube/v3/search?part=snippet&type=video&videoLicense=creativeCommon&videoEmbeddable=true&videoDuration=short&q={title}&key={YOUTUBE_API_KEY}`.
   - Implement `resolveMediaForCard(title, category, fallbackImageUrl)`: Executes the 3-tier cascade and defaults to authentic Wikipedia image if no relevant video is found.
2. **Content Pool (`server/contentPool.ts`)**:
   - Wire `resolveMediaForCard` into `fetchWikipediaCard` and seed card initialization.
   - Preserve all existing sanitization, section parsing, and category membership logic.
3. **Feed Engine (`server/feedEngine.ts`)**:
   - Keep 100% of the existing feed recommendation, Laplace scoring, time decay, deduplication, and 5-slot Hook Zone logic intact without reordering or dropping topics.
4. **Client Player (`src/components/media/SmartScrollMediaViewer.tsx`)**:
   - Support both native `<video>` elements (for direct Wikimedia/NASA streams) and responsive YouTube CC embeds with autoplay and tap-to-toggle audio/playback.
   - Implement error boundary to fall back to the article poster if YouTube video embedding is restricted.
5. **Narrative Card (`src/components/cards/NarrativeHookCard.tsx`)**:
   - Render `SmartScrollMediaViewer` for video and image cards; render bold editorial typography for text-dominant cards over the archival wash.
6. **Verification**:
   - Verify TypeScript compilation, test YouTube API search responses, test direct stream playback, and verify that feed ranking is preserved.
