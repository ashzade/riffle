# Product Requirement Document (PRD)

## 1. Introduction & Core Philosophy
### 1.1 Purpose
This document specifies the algorithmic, data, and behavioral requirements for the content curation and recommendation engine powering **SmartScroll**, a B2C educational web application. The platform hijacks infinite scrolling loops ("doomscrolling") and redirects them toward low-friction, high-intrigue micro-learning.

### 1.2 Algorithmic Constraints
* **No AI/LLM Text Generation:** Content consists exclusively of unmodified text blocks extracted directly from Wikipedia sections.
* **No Dry Reference Material:** Standard introduction summaries, timelines, and stub articles are systematically filtered out.
* **Dynamic Variation:** The feed must look and feel unique upon every refresh or session launch, even when relying on a static or slow-moving database pool.

---

## 2. Technical Architecture & Component Specifications
### 2.1 Core Routing Matrix
The system acts as a middleware engine communicating with external APIs and a local metrics database to construct a unified feed array.

```
       +-----------------------------------------------------------+
       |                  SmartScroll Middleware                   |
       +-----------------------------------------------------------+
                               |     |     |
        +----------------------+     |     +----------------------+
        |                            |                            |
        v (Curation Entry)           v (Engagement Tracking)      v (Algorithmic Sorting)
+-------------------+      +-------------------+      +-------------------+
|  Wikimedia APIs   |      |  Metrics DB       |      | Dynamic Slotting  |
|  (MediaWiki/Data) |      |  (Impressions/Sw) |      | Engine            |
+-------------------+      +-------------------+      +-------------------+
```

### 2.2 Target Curation Sources
#### 1. Discovery Categories (Automatic Feed Seeds)
The feed engine targets child entries from these curated category groupings:
* **Historical Anomalies & Mysteries:** `Category:Historical_mysteries`, `Category:Anomalies`, `Category:Lost_cities_and_towns`, `Category:Ghost_ships`
* **Scientific Phenomena & Oddities:** `Category:Fringe_science`, `Category:Accidental_discoveries`, `Category:Unexplained_phenomena`, `Category:Cryptids`
* **Biographical Intrigue & High Drama:** `Category:Lists_of_unusual_deaths`, `Category:Impostors`, `Category:Hermits`, `Category:People_who_disappeared_mysteriously`
* **Cultural Myths, Hoaxes, & Lore:** `Category:Common_misconceptions`, `Category:Mythological_objects`, `Category:Literary_hoaxes`, `Category:Urban_legends`

#### 2. Section Header Hooks (Text Extractor Filtering)
The engine evaluates an article's section tree, matching headers against this case-insensitive dictionary:
* `misconception`, `discovery`, `controversy`, `legend`, `myth`, `purpose`, `hoax`, `legacy`, `curse`, `origin`

---

## 3. Feed Generation & Sorting Algorithm
### 3.1 Metrics Tracking (Engagement Score)
The system tracks two running integers for every content card item ID:
* `total_impressions`: Increment when a card is delivered in a payload.
* `total_swipes`: Increment when a user swiped to open/expand the facts.

The system calculates a raw **Engagement Score** using Laplace smoothing:
$$\text{Engagement Score} = \frac{\text{total\_swipes} + 1}{\text{total\_impressions} + 2}$$

To prevent historical viral cards from locking up top positions, a **Final Rank Score** is calculated every 24 hours using time fatigue decay:
$$\text{Final Rank Score} = \frac{\text{Engagement Score}}{(\text{Days Since Added} + 1)^{1.2}}$$

Items with top-tier scores are assigned to the **Trending Pool**.

### 3.2 Dynamic Slotting Matrix (Slots 1–5)
When building a new feed array, the engine must reserve slots 1 through 5 (The Hook Zone) to highlight high-engagement content while guaranteeing instant variety. The slots are populated using random sampling across tiers, rather than strict top-to-bottom ranking:
* **Slot 1 (Top Tier Anchor):** Randomly sample 1 card from the top 5% of the Trending Pool.
* **Slot 2 (Mid-High Anchor):** Randomly sample 1 card from the 5%–10% bracket of the Trending Pool.
* **Slot 3 (Control Infusion):** Randomly sample 1 brand-new or unranked card from the general infinite pool.
* **Slot 4 (Rising Tier Anchor):** Randomly sample 1 card from the 10%–20% bracket of the Trending Pool.
* **Slot 5 (Control Infusion):** Randomly sample 1 brand-new or unranked card from the general infinite pool.

### 3.3 The Discovery Zone (Slots 6+)
From Slot 6 onward, the feed utilizes **Category Multiplexing** to loop through items sequentially by alternating parent categories (e.g., Biography → Science → Myth → History), preventing category grouping clusters.

### 3.4 Client-Side Local Deduplication
The client application tracks card item IDs that have been scrolled past inside a local tracking array (`seenIds`).
* The `seenIds` array is passed along during fetch requests.
* The backend filtering engine must drop any matches from the generated payload, completely barring them from appearing in Slots 1–5 or the Discovery Zone.

---

## 4. Data Contracts & Interfaces
### 4.1 Input Payload: Feed Generation Request
```json
{
  "curationType": "automatic",
  "seenIds": ["hash_1a2b3c", "hash_4d5e6f", "hash_7g8h9i"],
  "limit": 20
}
```

### 4.2 Output Payload: Unified Feed Card
```typescript
interface SmartScrollCard {
  id: string;            // SHA-256 hash of (Wikipedia Page Title + Section Index)
  title: string;         // Clean plain-text article title
  sourceUrl: string;     // URL linking back to the source Wikipedia page
  imageUrl?: string;     // Main preview image URL metadata (if available)
  hookSection: {
    title: string;       // Name of the matched section header
    rawText: string;     // Cleaned HTML string containing section paragraph data
  };
  metadata: {
    curationType: "automatic" | "user_theme";
    slotIndex: number;   // Assigned position inside the current payload array
  };
}
```

### 4.3 Data Sanitization Pipeline
Before content is pushed to the database or output payload, all parsed text strings must pass through a strict regex-based pipeline:
1. **Strip Citations:** Strip out bracketed footprints (e.g., `[1]`, `[2]`) and tags (`[citation needed]`) using `/\\\[\\d+\\\]|\\[citation needed\\]/g`.
2. **Interface Removal:** Strip editing handles, redlink identifiers, and layout table artifacts.
3. **Fallback Content Guard:** If an assigned article lacks a header matching the section hook dictionary, the pipeline captures `section: 1` (the block directly following the introductory summary) to guarantee delivery execution.
