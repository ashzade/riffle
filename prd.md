# SmartScroll - Product Requirement Document (PRD)

## 1. Executive Summary

**SmartScroll** is a B2C educational web application designed to hijack the dopamine loops of infinite scrolling ("doomscrolling") and redirect them toward light, frictionless, and entertaining learning. Users scroll through an endless, high-context, mixed-media feed of non-biographical historical and scientific topics, curated for maximum narrative intrigue without feeling like an academic chore.

To ensure the lowest barrier to entry and rapid user acquisition, the product features an implicit **Auto-Authentication layer**. Users are seamlessly authenticated on the backend upon landing, bypassing fill-out forms, passwords, or explicit onboarding check-points.

As users engage with the feed, they can optionally escalate their session to an authenticated account via **Google, Apple, or Magic Links** to preserve their curated streams and progress across devices. Behind the scenes, real-time engagement telemetry feeds a proprietary **Community Trends Engine** and **Rabbit Hole Engine**, surfacing high-retention, surprising, and unexpected historical content across the ecosystem.

## 2. Core Constraints & Guarantees

* **Zero-Friction Onboarding:** The infinite feed is immediately accessible and scrollable upon landing.

* **Auto-Authentication First:** User accounts are generated programmatically behind the scenes upon the first scroll action.

* **Optional Identity Escalation:** Users can link their anonymous session to Google, Apple OAuth, or Magic Links at any time without losing saved streams or custom feeds.

* **Trust-Preserving Curation:** Content consists of verbatim Wikipedia extracts and curated historical media, preserving full encyclopedic authenticity without generative AI text hallucination.

* **No Biographies or Pop Culture:** The trending engine strictly excludes living people, individual biographical profiles, entertainment celebrities, and ephemeral pop-culture phenomena.

* **Guaranteed Topic Depth:** All surfaced trending topics must meet strict structural depth thresholds (>10 linked sub-topics / 1,500+ words) to ensure they can support immersive deep dives.

* **Anonymized Telemetry:** Interaction metrics (dwell times, card impressions, link clicks) are tracked anonymously to calculate engagement velocity without storing identifiable behavioral profiles.

## 3. System Architecture & High-Throughput Data Flow

To handle high-frequency infinite scroll operations and click telemetry smoothly without creating PostgreSQL database write-bottlenecks, the architecture leverages an **In-Memory Redis Telemetry Queue** before flushing aggregated metrics to persistent server storage.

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
| * Card Impressions    |         | * Format Shuffling & Rabbit Holes   |
+-----------------------+         +-------------------------------------+
                                            |               ^
                                   Persists |               | Reads Auth
                                   Auth     v               | Token
                                  +-------------------------------------+
                                  |         LOCAL DEVICE STORAGE        |
                                  |-------------------------------------|
                                  | * Anonymous Handshake JWT Token     |
                                  +-------------------------------------+


```

## 4. Product Features & User Experience

### 4.1 Feature 1: Infinite Scroll Engine & Daily Home Feed

The feed operates as a continuous, unbounded stream powered by an infinite scroll pre-fetching algorithm.

* **Infinite Scroll Architecture:**

  * *Prefetch Buffer:* The client maintains a rolling buffer of 10 upcoming cards in memory. When the user is within 3 cards of the bottom, a background payload fetch retrieves the next chunk of 10 cards to eliminate loading spinners.

  * *DOM Virtualization:* To ensure smooth 60fps scrolling on mobile browsers during extended sessions, cards outside the active viewport window (+/- 3 cards) are recycled/virtualized to prevent memory bloat.

* **Trending Engine Filtering (Exclusions & Depth Protocols):**

  * *People & Pop Culture Exclusion:* Filter rules automatically drop articles under MediaWiki categories like `Category:Living_people`, `Category:Births_by_year`, `Category:Deaths_by_year`, `Category:Pop_culture`, and entertainment namespaces.

  * *Topic Depth Validation:* Candidates must satisfy minimum structural requirements: page length ≥ 1,500 words, at least 3 sub-sections, and an internal link degree ≥ 10. Pop-culture stubs and surface-level articles are automatically rejected.

* **Section Extraction (No LLM Rewrites):** To retain complete encyclopedic trust, the backend parses MediaWiki JSON endpoints to extract verbatim text from specific high-interest sections:

  * *Fun / Bizarre Facts:* Extracted from `== Misconceptions ==`, `== Anecdotes ==`, `== Cultural Impact ==`, or `== Trivia ==`.

  * *Controversies & Rivalries:* Extracted from `== Criticism ==`, `== Controversies ==`, or `== Historiography ==`.

* **Multi-Media Sourcing Pipeline:** Pulls high-resolution visual assets beyond default lead images using open APIs while strictly adhering to open-access licensing:

  * *Wikimedia Commons API:* Images, historical maps, and public domain media with automated CC-BY attribution.

  * *Institutional APIs:* Public domain assets sourced from the Smithsonian, Metropolitan Museum of Art (CC0), Library of Congress, and Internet Archive.

### 4.2 Feature 2: Custom Feeds & The Rabbit Hole Engine

Users can search for specific historical topics to generate fresh multi-card feeds.

* **On-Demand Assembly:** Generates a custom stream of 10-15 themed cards on any queried topic.

* **The Rabbit Hole Engine:** To recreate the discovery loops of Reddit, the recommendation system mines Wikipedia's link graph (`wikilinks`). Every 5–7 swipes, the feed injects a "Tangential Rabbit Hole" card that links to a fascinating related topic (e.g., *From "The Roman Empire" → "Silk Trade in Han Dynasty China" → "Ancient Maritime Trade Routes"*).

* **Inline "Branch Off" Trigger:** Users can tap an inline button on any rabbit hole card to instantly pivot their infinite stream down that tangential sub-topic.

### 4.3 Feature 3: Auto-Authentication & Frictionless Escalation

* **Silent Initialization:** An anonymous session token is generated on the user's first scroll action, unlocking backend features like custom stream creation and feed editing immediately.

* **Account Escalation (Google / Apple / Magic Link):** Users can link their anonymous session to a permanent account via single-tap Google OAuth, Apple Sign-In, or a passwordless Magic Link. This merges their anonymous UUID session history and custom feeds into a secure, persistent identity across devices.

### 4.4 Feature 4: Hybrid Reddit/TikTok UI & Format Shuffling

The interface combines Reddit's rich text card hierarchy with TikTok's full-screen vertical snapping scroll.

```
+-------------------------------------------------------------------+
| 🌐 REGIONAL HISTORICAL DATA             👁️ 142,500 Readers Yesterday |
| Focus: Roman Empire Administration                                |
+-------------------------------------------------------------------+
|                                                                   |
|              [ PROMINENT SCANNABLE STORY TITLE HOOK ]             |
|                                                                   |
|                  [ HIGH-QUALITY MEDIA CONTAINER ]                 |
|            (Shrinks smoothly if article has no image)             |
|                                                                   |
+-------------------------------------------------------------------+
| Context Narrative:                                                |
| The Praetorian Guard grew so politically powerful that in 193 AD, |
| they assassinated Emperor Pertinax and famously put the entire    |
| Roman Empire up for auction to the highest bidder.                |
+-------------------------------------------------------------------+
| 🔍 Deep Dive Rate: 12.4% CTR         | 🔬 Verification Rate: 8.2%  |
| 🔖 Verified Sources: 42 Citations    | ⏳ Fact Revisions: 1,204   |
+-------------------------------------------------------------------+


```

#### Format Shuffling (Dynamic Feed Variety)

To keep infinite scrolling visually engaging, the feed dynamically cycles between 4 distinct card layouts:

1. **Narrative Story Card:** Main introductory narrative snippet.

2. **Highlight / Quote Card:** Verbatim excerpt highlighting a bizarre, controversial, or fun historical detail.

3. **Media Spotlight Card:** High-resolution historical artifact, vintage map, or public-domain video clip with a contextual caption.

4. **Rabbit Hole Bridge Card:** A visual gateway highlighting an unexpected connection to an adjacent topic.

#### Refined Attention Velocity & Trend Scoring

To measure genuine community interest and eliminate clickbait bias, community trend rankings rely on dwell time in addition to CTR:

$$
\text{Attention Velocity Score} = (\text{Dwell Time Factor} \times 1.5) + (\text{Wikipedia CTR} \times 1.0) + (\text{Citation CTR} \times 1.5)
$$

* **Dwell Time Factor:** Normalized time spent reading a card prior to swiping (capped at 2.0 to prevent idle background tab skew).

## 5. Technical Data Schemas

### 5.1 Relational Database Layout (PostgreSQL)

```
-- 1. App Users Table (Anonymous UUID initialized, scalable to Auth Providers)
CREATE TABLE app_users (
    user_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    email VARCHAR(255) UNIQUE,
    auth_provider VARCHAR(50) DEFAULT 'anonymous', -- 'anonymous', 'google', 'apple', 'magic_link'
    assigned_pseudonym VARCHAR(100) NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- 2. Topics Directory Table (With depth and category filtering attributes)
CREATE TABLE topics_directory (
    topic_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    topic_slug VARCHAR(255) UNIQUE NOT NULL,
    display_name VARCHAR(255) NOT NULL,
    search_queries TEXT[] NOT NULL,
    is_biography BOOLEAN DEFAULT FALSE, -- Flagged TRUE to exclude from general trends
    article_word_count INT DEFAULT 0,    -- Must be >= 1500 to support deep dives
    view_count INT DEFAULT 0,
    rolling_attention_velocity NUMERIC(5,2) DEFAULT 0.00,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    creator_id UUID REFERENCES app_users(user_id) ON DELETE SET NULL
);

-- 3. Topic Cached Cards Table
CREATE TABLE topic_cached_cards (
    card_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    topic_id UUID REFERENCES topics_directory(topic_id) ON DELETE CASCADE,
    card_type VARCHAR(50) DEFAULT 'narrative', -- 'narrative', 'highlight', 'media', 'rabbit_hole'
    title VARCHAR(255) NOT NULL,
    extract_text TEXT NOT NULL,
    media_url TEXT,
    media_attribution TEXT,
    source_link TEXT NOT NULL,
    display_order INT DEFAULT 0,
    global_daily_readers INT DEFAULT 0,
    verified_citations INT DEFAULT 0,
    -- Metrics tracked asynchronously via Redis
    total_impressions INT DEFAULT 1,
    avg_dwell_time_seconds NUMERIC(5,2) DEFAULT 0.00,
    wikipedia_clicks INT DEFAULT 0,
    citation_clicks INT DEFAULT 0
);


```

### 5.2 JSON Feed Output Model

```
{
  "id": "card_042acb",
  "card_type": "highlight",
  "title": "The Praetorian Guard",
  "focus_tag": "Roman Empire Administration",
  "extract_text": "In 193 AD, the Praetorian Guard assassinated Emperor Pertinax and put the entire Roman Empire up for auction to the highest bidder, which was won by Didius Julianus.",
  "media_url": "https://upload.wikimedia.org/wikipedia/commons/thumb/a/a2/Praetorians.jpg",
  "media_attribution": "Public Domain / Wikimedia Commons",
  "source_url": "https://en.wikipedia.org/wiki/Praetorian_Guard",
  "creator_pseudonym": "Curator_Caesar_402",
  "engagement_metrics": {
    "global_daily_readers": 89400,
    "historical_revisions": 2408,
    "verified_citations": 142,
    "wikipedia_ctr": "12.4%",
    "citation_ctr": "8.2%",
    "attention_velocity": 4.12
  }
}


```

## 6. The 3-Second First-Session Loop

1. **Card 1: The Hook (Zero Friction)**

   * **Visual:** Full-screen snapping card reading: *"Welcome to SmartScroll. Start flipping up."*

   * **Content:** 2-sentence micro-hook explaining that their thumb is about to explore history's strangest stories instead of wasting time.

   * **Action:** Subtle, pulsing "swipe up" visual prompt.

2. **Card 2: The First Historical Twist**

   * **Experience:** User swipes up; the view snaps satisfyingly into Card 2 via the infinite scroll prefetch engine.

   * **Content:** A dramatic, fun historical quote card (e.g., *How a Roman Emperor auctioned off the entire empire*).

   * **Metrics Reveal:** Displays real human interest telemetry at the bottom (**"👁️ 142k Global Readers Yesterday"**).

3. **Card 3: Discovery & Search Console**

   * **Experience:** Minimalist inline search bar and dynamic trending topic category chips embedded into the scroll flow.

   * **Dynamic Suggestions Engine:** Suggested topic chips are queried directly from `topics_directory` where `rolling_attention_velocity` ranks in the top percentile, `is_biography = FALSE`, and `article_word_count >= 1500`.

   * **Copy:** *"Your session is live. Tap a trending topic below or search an obsession to start a custom feed."*