# Product Requirement Document (PRD)
## SmartScroll: Media Architecture, Ratio Rules & Dynamic Feed Engine

---

## 1. Executive Summary & Core Philosophy

### 1.1 Purpose
This document specifies the algorithmic, data, media sourcing, and behavioral requirements for **SmartScroll**, a B2C educational web application. The platform hijacks infinite scrolling habits ("doomscrolling") and redirects them toward low-friction, high-intrigue micro-learning using real-world history, science, and cultural anomalies paired with rich visual media.

### 1.2 Core Constraints
* **No AI/LLM Text Generation:** Content text consists exclusively of unmodified text blocks extracted directly from Wikipedia sections.
* **No Dry Reference Material:** Standard intro summaries, raw timelines, and stub articles are systematically filtered out.
* **Mixed Media Enrichment:** Every card must deliver a visual or video payload sourced exclusively from permissive, royalty-free licensing pathways (Public Domain, CC0, CC BY, CC BY-SA).
* **Strict UX Autoplay Standard:** Direct video files (`.mp4`/`.webm`) are prioritized over iframe embeds to preserve seamless, inline, muted video loops within the micro-learning feed.

---

## 2. Optimal Media Mix & Content Ratio Matrix

To maximize swipe engagement, session duration, and retention without inducing cognitive fatigue, the feed engine must strictly enforce media distribution across any 20-card payload window.

### 2.1 Enforced Media Ratio (Per 20-Card Chunk)

| Media Type | Target Ratio | Count (per 20 cards) | Ideal Sub-Category / Format | Engagement Purpose |
| :--- | :--- | :--- | :--- | :--- |
| **Short Loop Video** | **50%** | **10 Cards** | Archival footage, historical clips, science animations, short CC explainers (`.mp4`/`.webm` prioritized over embeds) | **Primary Hook:** Drives peak visual retention and instant swipe velocity. |
| **High-Res Imagery** | **35%** | **7 Cards** | Historic photos, macro biology, astronomical captures, museum artifact scans, maps | **Deep Curiosity:** Allows users to examine visual detail alongside factual text. |
| **Text-Dominant / Graphic** | **15%** | **3 Cards** | High-intrigue quote blocks, historic manuscript quotes, paradoxical text hooks | **Pacing Breaker:** Prevents visual over-stimulation and provides rhythm variation. |

### 2.2 Consecutive Media Cadence Rules
To avoid media clustering (e.g., three YouTube embeds in a row causing latency or UX friction):
* **No Tier-3 YouTube Embeds in Back-to-Back Slots:** If Card $N$ is a YouTube embed, Card $N+1$ **must** be a direct stream (`.mp4`/`.webm`) or a high-res image.
* **Maximum 2 Consecutive Pure Video Cards:** Every sequence of 3 cards must contain at least one image or text-dominant card.
* **Text-Only Safeguard Limit:** Text-only cards must never sit in Slot 1 or Slot 2 of the feed.

---

## 3. Technical Architecture & Routing Matrix

```
                                +-----------------------------------------------------------+
                                |                  SmartScroll Middleware                   |
                                +-----------------------------------------------------------+
                                                           |     |     |
                 +-----------------------------------------+     |     +-----------------------------------------+
                 |                                               |                                               |
                 v (Text Parsing Engine)                         v (Engagement Tracking)                         v (Algorithmic Slotting)
+-----------------------------------+               +---------------------------+               +-----------------------------------+
|          MediaWiki API            |               |        Metrics DB         |               |      Dynamic Slotting Engine      |
|    (Categories & Headers)         |               |   (Impressions / Swipes)  |               |  (Trending, Ratios, Categories)   |
+-----------------------------------+               +---------------------------+               +-----------------------------------+
                 |
                 v (Media Resolution Pipeline)
+----------------------------------------------------------------------------------------------------------------------------------+
| Layer 1: Wikimedia / Wikidata (P18/P10 API)  --->  Layer 2: NASA & Smithsonian APIs  --->  Layer 3: YouTube CC Data API (v3)      |
+----------------------------------------------------------------------------------------------------------------------------------+
```

---

## 4. Multi-Tier Media Sourcing & Resolution Engine

When a Wikipedia article entity is ingested, the middleware resolves visual media using a 3-tier fallback matrix while respecting license requirements.

### 4.1 Sourcing Hierarchy Matrix

| Tier | Provider | API / Endpoint | Supported Media | Licensing | Playback & UX Rules |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Tier 1 (Primary)** | **Wikimedia Commons & Wikidata** | `action=query` via MediaWiki API<br>Wikidata Claims `P18` (Image), `P10` (Video) | High-res Images (`.jpg`, `.png`, `.svg`), Video (`.webm`, `.mp4`), Audio (`.ogg`) | Public Domain, CC BY, CC BY-SA | **Direct Native Stream:** Full programmatic control, native inline autoplay (muted), smooth looping. |
| **Tier 2 (Science & History)** | **NASA API & Smithsonian Open Access** | `images-api.nasa.gov/search`<br>`api.si.edu/openaccess/v1/search` | Space & historical footage, archival clips, 2D art, artifact scans | Public Domain, CC0 | **Direct Native Stream:** Full custom player control, zero third-party branding overlays. |
| **Tier 3 (Fallback)** | **YouTube Data API v3** | `youtube/v3/search?videoLicense=creativeCommon&videoEmbeddable=true` | Short-form explainer & documentary video clips (`videoDuration=short`) | Creative Commons (CC BY) | **iFrame Embed:** Embedded YouTube Player (`react-native-youtube-iframe` or web API). |

### 4.2 YouTube API Constraints & Takedown Handling
When Tier 3 fallback queries trigger YouTube Data API v3 calls, the request **must** satisfy the following parameter schema:

```http
GET https://www.googleapis.com/youtube/v3/search?
  part=snippet&
  type=video&
  videoLicense=creativeCommon&
  videoEmbeddable=true&
  videoDuration=short&
  q={wikipedia_article_title}&
  key={YOUTUBE_API_KEY}
```

#### Client-Side Player Safeguards for Embedded Videos:
* **Error `101` / `150` (Disabled Embedding):** Instantly suppress card, log ID to backend blacklist, swap player UI to cached fallback image.
* **Error `100` (Private / Deleted Video):** Immediately drop card from client state and request slot replacement from backend.
* **TOS Compliance:** No paywalls or external ads may be placed directly over embedded YouTube video frames.

---

## 5. Feed Generation & Sorting Algorithm

### 5.1 Metrics Tracking & Decay Scoring
Every card tracks two integers: `total_impressions` and `total_swipes`.
The raw **Engagement Score** uses Laplace smoothing:
$$\text{Engagement Score} = \frac{\text{total\_swipes} + 1}{\text{total\_impressions} + 2}$$

Every 24 hours, a **Final Rank Score** applies time fatigue to rotate viral content:
$$\text{Final Rank Score} = \frac{\text{Engagement Score}}{(\text{Days Since Added} + 1)^{1.2}}$$

### 5.2 Dynamic Slotting Matrix (Slots 1–5: The Hook Zone)
The engine reserves slots 1 through 5 for engagement priming:
* **Slot 1 (Top Tier Video/Image Anchor):** Random sample from top 5% of Trending Pool (Must contain Video or High-Res Image).
* **Slot 2 (Mid-High Anchor):** Random sample from 5%–10% bracket of Trending Pool.
* **Slot 3 (Control Infusion):** Random sample of unranked/new cards.
* **Slot 4 (Rising Tier Anchor):** Random sample from 10%–20% bracket of Trending Pool.
* **Slot 5 (Control Infusion):** Random sample of unranked/new cards.

### 5.3 Discovery Zone (Slot 6+) & Ratio Interleaver
From Slot 6 onward, payload construction interleaves items to satisfy both:
1. **Category Multiplexing:** Rotates *Biography → Science → Myth → History*.
2. **Media Mix Enforcement:** Maintains the **50% Video / 35% Image / 15% Text** target distribution per payload chunk.

### 5.4 Client Local Deduplication
The client passes `seenIds` in fetch requests. The backend drops matches from payloads before slot assignment.

---

## 6. Data Contracts & Interfaces

### 6.1 Expanded Unified Feed Card (`SmartScrollCard`)

```typescript
export interface SmartScrollCard {
  /** SHA-256 hash of (Wikipedia Page Title + Section Index) */
  id: string;
  
  /** Clean plain-text article title */
  title: string;
  
  /** Source URL pointing back to Wikipedia article */
  sourceUrl: string;

  /** Media asset payload and licensing metadata */
  media: {
    /** Asset delivery engine provider */
    provider: "wikimedia" | "nasa" | "smithsonian" | "youtube" | "none";
    
    /** Content media class */
    type: "video" | "image" | "text_only";
    
    /** 
     * Direct file URL (.mp4, .webm, .jpg) OR YouTube Video ID when provider === "youtube"
     */
    url?: string;
    
    /** Optional poster image URL for video preload frames */
    thumbnailUrl?: string;
    
    /** Standardized license indicator */
    license: "Public Domain" | "CC0" | "CC-BY-4.0" | "CC-BY-3.0" | "CC-BY-SA-4.0" | "N/A";
    
    /** Required attribution string for CC assets */
    attribution?: string;
  };

  /** The specific hooked section parsed from Wikipedia */
  hookSection: {
    /** Name of matched section header (e.g., "Misconceptions", "Discovery") */
    title: string;
    
    /** Cleaned HTML string containing section body */
    rawText: string;
  };

  /** Analytics and dynamic slotting metadata */
  metadata: {
    curationType: "automatic" | "user_theme";
    slotIndex: number;
    mediaCategoryRatio: "video" | "image" | "text_only";
  };
}
```

### 6.2 Input Payload Interface (Client Feed Fetch)

```json
{
  "curationType": "automatic",
  "seenIds": [
    "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    "f2ca1bb6c7e907d06dafe4687e579fce76b37e4e93b7605022da52e6ccc26fd2"
  ],
  "limit": 20
}
```

---

## 7. Data Sanitization & Content Integrity Pipeline

All ingested Wikipedia text passes through a 3-step regex cleaning pipeline:

1. **Strip Footnotes & Citations:** Remove bracketed references (`[1]`, `[2]`, `[citation needed]`) via `/\[\d+\]|\[citation needed\]/g`.
2. **Interface Removal:** Strip editing handles, redlink identifiers, table markup, and navigational banners.
3. **Fallback Hook Guard:** If an article lacks an explicit matching section header (`misconception`, `discovery`, `controversy`, `legend`, `myth`, `purpose`, `hoax`, `legacy`, `curse`, `origin`), automatically extract `section: 1` (the block directly following the summary preamble).