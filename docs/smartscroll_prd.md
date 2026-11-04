# SmartScroll - Product Requirement Document (PRD)

## 1. Executive Summary & Core Philosophy

**SmartScroll** is a B2C educational web application designed to hijack the dopamine loops of infinite scrolling ("doomscrolling") and redirect them toward low-friction, high-intrigue micro-learning. By replacing low-quality social media content with high-context, authentic historical and scientific narratives, SmartScroll turns idle screen time into a guilt-free habit.

### 1.1 Strategic Vision: Frictionless Gateway Learning
SmartScroll is explicitly positioned as **"Frictionless Gateway Learning."** The product goal extends beyond merely maintaining user swipe time; it actively aims to translate passive curiosity into active depth. 

* **Primary Success Metric — Depth Conversions:** While session duration measures basic retention, the primary North Star metric is **Depth Conversion Rate (DCR)**—defined as the percentage of scroll sessions where a user transitions from passive swiping to active exploration (e.g., expanding a topic deep-dive, tapping a citation verification link, or saving/exporting a topic to an offline collection).

### 1.2 Target Mindsets & Daily Micro-Moments
* **The "Guilt-Free Reset" (Primary Use Case):** Users seeking a 10-minute mental break during daily commutes, bedtime wind-downs, or work pauses who desire fast dopamine stimulation without the brain fog, outrage, or guilt associated with traditional social media.
* **The "Lifelong Knowledge Collector" (Secondary Use Case):** Curiosists, trivia enthusiasts, and lifelong learners seeking a continuous, high-protein stream of non-trivial mental fodder and contextual history.

---

## 2. Core Constraints & Guarantees

* **Zero-Friction Onboarding:** The infinite feed is instantly accessible and scrollable upon landing without fill-out forms or paywalls.
* **Auto-Authentication Layer:** Anonymous accounts are generated programmatically on the backend upon the first scroll action via persistent device JSON Web Tokens (JWT).
* **Optional Identity Escalation:** Users can merge their anonymous UUID history and custom feeds into permanent OAuth accounts (Google, Apple, or Magic Link) at any point.
* **No AI/LLM Text Generation:** Content consists exclusively of unmodified text blocks extracted directly from Wikipedia sections, eliminating text hallucination risks and preserving encyclopedic authenticity.
* **Narrative Philosophy (Structural Events over Celebrity Chronology):** The trending engine excludes linear birth-to-death celebrity biographies and pop-culture gossip, adhering to a strict rule: **"Focus on Structural Events & Phenomena over Celebrity Chronology."**
  * *Disallowed:* A linear birth-to-death biography of Napoleon Bonaparte.
  * *Allowed:* *The Logistics of the 1812 French Invasion of Russia* or *How the Napoleonic Code Restructured European Law*, as well as high-intrigue non-celebrity historical anomalies (e.g., mysterious disappearances or unusual historical imposter cases).
* **Guaranteed Topic Depth:** Surfaced trending topics must meet strict structural depth thresholds ($\ge 1,500$ words, $\ge 3$ sub-sections, and an internal link degree $\ge 10$) to support deep dives.
* **Anonymized Telemetry:** Dwell time, card impressions, and outbound link clicks are tracked anonymously to calculate engagement velocity without building invasive personal advertising profiles.

---

## 3. System Architecture & High-Throughput Data Flow

To deliver high-frequency infinite scroll payloads while handling real-time interaction telemetry without creating database bottlenecks, SmartScroll utilizes an in-memory Redis Telemetry Queue alongside a dedicated Middleware Core Routing Matrix.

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
|  (MediaWiki/Data) |      | (Redis / Postgres)|      | Engine            |
+-------------------+      +-------------------+      +-------------------+
```

### 3.1 Data Flow Architecture

```
+-----------------------------------------------------------------------+
|                         GLOBAL SERVER STORAGE                         |
|-----------------------------------------------------------------------|
| * PostgreSQL Relational Database (Users, Topics, Cards)               |
| * Cached Daily Home Feed Packages & Topic Directories                 |
+-----------------------------------------------------------------------+
            ^                                       |
            | Aggregated Batch                      | Streams Feed Content
            | Writes (Every 60s)                    | & Custom Topics
+-----------------------+                           v
|  REDIS TELEMETRY QUEUE|         +-------------------------------------+
|-----------------------|         |          CLIENT INTERFACE           |
| * Dwell Times         |<--------|        (SmartScroll App UX)         |
| * Wikipedia Clicks    |  Events |-------------------------------------|
| * Citation Clicks     |  (JSON) | * TikTok-Style Infinite Snap Scroll |
| * Card Impressions    |         | * Format Shuffling & Custom Feeds   |
+-----------------------+         +-------------------------------------+
                                            |               ^
                                   Persists |               | Reads Auth
                                   Auth     v               | Token
                                  +-------------------------------------+
                                  |         LOCAL DEVICE STORAGE        |
                                  |-------------------------------------|
                                  | * Anonymous Handshake JWT Token     |
                                  | * Local `seenIds` Tracking Array    |
                                  +-------------------------------------+
```

---

## 4. Feed Generation & Recommendation Engine

### 4.1 Target Curation Sources & Header Filtering
The feed engine automatically fetches child entries from curated category seeds and extracts text based on high-intrigue section headers:

#### Category Seeds
1. **Historical Anomalies & Mysteries:** `Category:Historical_mysteries`, `Category:Anomalies`, `Category:Lost_cities_and_towns`, `Category:Ghost_ships`
2. **Scientific Phenomena & Oddities:** `Category:Fringe_science`, `Category:Accidental_discoveries`, `Category:Unexplained_phenomena`, `Category:Cryptids`
3. **Biographical Intrigue & High Drama:** `Category:Lists_of_unusual_deaths`, `Category:Impostors`, `Category:Hermits`, `Category:People_who_disappeared_mysteriously`
4. **Cultural Myths, Hoaxes, & Lore:** `Category:Common_misconceptions`, `Category:Mythological_objects`, `Category:Literary_hoaxes`, `Category:Urban_legends`

#### Section Header Dictionary
The text extractor evaluates an article's section tree, matching section titles against this case-insensitive dictionary:
* `misconception`, `discovery`, `controversy`, `legend`, `myth`, `purpose`, `hoax`, `legacy`, `curse`, `origin`

### 4.2 Metrics Tracking & Ranking Formulas
To measure card performance, the system tracks two running integers per content card:
* `total_impressions`: Incremented when a card is delivered in a payload.
* `total_swipes`: Incremented when a user swipes past or expands the card details.

Raw card engagement is calculated using Laplace smoothing:

$$\text{Engagement Score} = \frac{\text{total\_swipes} + 1}{\text{total\_impressions} + 2}$$

To prevent viral historical cards from permanently dominating the top feeds, a **Final Rank Score** is calculated every 24 hours using time fatigue decay:

$$\text{Final Rank Score} = \frac{\text{Engagement Score}}{(\text{Days Since Added} + 1)^{1.2}}$$

Cards with top-tier scores populate the **Trending Pool**.

### 4.3 Dynamic Feed Assembly & Slotting Matrix

#### The Hook Zone (Slots 1–5)
When building a new feed payload, the backend reserves slots 1 through 5 to guarantee immediate visual intrigue and dynamic session-to-session variation using random bracket sampling:

| Slot | Pool Bracket | Selection Strategy |
| :--- | :--- | :--- |
| **Slot 1** | Top 5% Trending Pool | Random sample from top tier anchor cards |
| **Slot 2** | 5%–10% Trending Pool | Random sample from mid-high anchor cards |
| **Slot 3** | Control Infusion | Random sample of unranked or brand-new cards |
| **Slot 4** | 10%–20% Trending Pool | Random sample from rising tier anchor cards |
| **Slot 5** | Control Infusion | Random sample of unranked or brand-new cards |

#### The Discovery Zone (Slots 6+)
From Slot 6 onward, the feed executes **Category Multiplexing**, systematically cycling through parent categories (e.g., *Biographical Intrigue $\rightarrow$ Scientific Phenomena $\rightarrow$ Cultural Myths $\rightarrow$ Historical Anomalies*) to prevent category clustering.

### 4.4 Client-Side Local Deduplication
* The client application maintains a `seenIds` array in local device storage containing IDs of all cards scrolled past.
* During API payload requests, the `seenIds` array is sent to the backend.
* The server drops matching card IDs prior to assembling Slots 1–5 and the Discovery Zone, ensuring zero duplicate cards within a session.

---

## 5. Data Sanitization & Content Pipeline

Before content is committed to PostgreSQL or delivered in JSON payloads, parsed text strings pass through a strict regex-based sanitization pipeline:

1. **Citation Stripping:** Strip bracketed citations (e.g., `[1]`, `[12]`) and tags (e.g., `[citation needed]`) using `/\[\d+\]|\[citation needed\]/g`.
2. **Interface Removal:** Remove MediaWiki edit handles, redlinks, and layout table artifacts.
3. **Fallback Content Guard:** If an article lacks a header matching the section dictionary, the pipeline captures `section: 1` (the block directly following the introductory summary) to guarantee delivery execution.