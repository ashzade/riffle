# Product Requirements Document (PRD)

## PRD-004: Pre-Narrated Media Feed Expansion (NASA APOD, DPLA/LoC, Wikipedia DYK)

> **Implementation status (2026-11): SHIPPED** with documented deviations — see
> `docs/pre-narrated-sources-plan.md` for the as-built plan and `docs/media.md` §4.3
> for the pipeline section. Summary of deviations from this PRD:
> * Sources are **topic sources** (standard cards in the existing pool), not a
>   special card kind; the 1-in-3 ratio is achieved by pool share, not enforced
>   in the feed engine (consistent with the no-cadence-enforcement rule).
> * **APOD moved to science.nasa.gov** (WordPress); the planetary API's image
>   fields now return the NASA logo, so the fetcher harvests the new site's
>   JSON-LD + explanation directly. No API key required.
> * The `featuredfeed` Atom endpoint is not served by the public Action API —
>   the Wikipedia main page "Did you know" section is used instead (same content).
> * LoC's `/free-to-use/{category}/?fo=json` slugs have churned; three verified
>   live categories are used. DPLA is key-gated (`DPLA_API_KEY`) and skipped
>   until a key is configured.
> * The 600px media floor is superseded by the app's existing 800×600 rule.
> * KR1's 100+ cards conflicts with the 80–120 pool; the pre-narrated share is
>   capped at 40 (`PRE_NARRATED_CAP`).

## 1. Executive Summary
SmartScroll users engage highest with content that pairs **high-impact visuals** with **pre-curated, narrative storytelling**. Transforming raw atomic datasets into engaging stories requires heavy prompt synthesis. 

This project expands the SmartScroll media feed by integrating three pre-narrated, high-authority open APIs (NASA APOD, DPLA / Library of Congress, and Wikimedia DYK/On-This-Day). These feeds supply human-written editorial narratives out-of-the-box, significantly reducing processing complexity while elevating visual and narrative content quality.

---

## 2. Objectives & Key Results (OKRs)

### Objectives
* Diversify feed content across **Space & Earth**, **World History**, and **Culture**.
* Reduce reliance on LLM narrative generation by ingesting professionally written stories directly.
* Increase daily user retention by surfacing rich visual media cards (photos, primary sources, historical artifacts).

### Key Results
* **KR1:** Ingest 100+ unique, pre-narrated media cards across the 3 sources within 48 hours of deployment.
* **KR2:** Increase average card dwell time by **15%** for media-rich visual cards compared to metric-only cards.

---

## 3. Data Sources & Integration Specifications

### 3.1 Source 1: NASA Astronomy Picture of the Day (APOD)
* **Category:** `Space & Earth`
* **Endpoint:** `GET https://api.nasa.gov/planetary/apod?api_key=DEMO_KEY&count=10`
* **Narrative Strength:** High-resolution space photography/diagrams accompanied by 150–250 word astronomer-written explanations.
* **Schema Mapping:**
  * `id`: `apod-{date}`
  * `title`: `title` field
  * `category`: `"Space & Earth"`
  * `media_url`: `hdurl` or `url` (if image)
  * `hook`: First sentence of `explanation` (max 15 words)
  * `body`: Full `explanation` field

---

### 3.2 Source 2: DPLA & Library of Congress "Today in History"
* **Category:** `World History`
* **Endpoints:**
  * **DPLA:** `GET https://api.dp.la/v2/items?q=*&api_key={KEY}`
  * **Library of Congress:** `GET https://loc.gov/free-to-use/{category}/?fo=json`
* **Narrative Strength:** Primary source documents, vintage photographs, maps, and artifacts with editorial context explaining historical significance.
* **Schema Mapping:**
  * `id`: `dpla-{hash}` or `loc-{item_id}`
  * `title`: Historical object/event title
  * `category`: `"World History"` or `"Art & Culture"`
  * `media_url`: High-resolution primary source image URL
  * `hook`: Editorial summary snippet
  * `body`: Curated historical context paragraph detailing cause, event, and impact

---

### 3.3 Source 3: Wikimedia "Did You Know" (DYK) & "On This Day"
* **Category:** `World History` / `Culture`
* **Endpoint:** `GET https://en.wikipedia.org/w/api.php?action=featuredfeed&feed=dyk&feedformat=atom`
* **Narrative Strength:** Human-curated trivia hooks linked to verified Wikipedia micro-summaries.
* **Schema Mapping:**
  * `id`: `wiki-dyk-{date_hash}`
  * `title`: Featured entity or historical event name
  * `category`: Dynamic (`"World History"`, `"Nature & Biology"`, `"Inventions & Tech"`)
  * `media_url`: Thumbnail / lead image URL from featured article
  * `hook`: "Did You Know..." statement (verbatim from feed)
  * `body`: First 2–3 sentences of the linked article summary

---


## 5. Technical Requirements & Ingestion Pipeline

```
[ NASA APOD API ]      ──┐
[ DPLA / LoC API ]     ──┼──> [ Ingestion Pipeline ] ──> [ Normalizer & Validator ] ──> [ SmartScroll Feed DB ]
[ Wikimedia DYK Feed ] ──┘
```

1. **Scheduled Fetcher:** Cron job running every 6 hours fetching batch items from each source.
2. **Media Filtering:** Reject items where `media.url` is missing or resolves to a low-resolution thumbnail (`< 600px` width).
3. **Text Sanitization:**
   * Strip HTML tags from Wikimedia Atom/RSS strings.
   * Enforce sentence count boundaries on `body` (2 to 4 sentences).
4. **De-duplication:** Check `id` against existing card cache to prevent re-ingesting daily items.

---

## 6. UI & Experience Requirements

* **Visual Card Layout:** Media (`media.url`) renders prominently at the top or background of the card.
* **Attribution Chip:** Display a subtle metadata chip at the bottom (e.g., `"Source: NASA APOD"` or `"Source: Library of Congress"`).
* **Infinite Scroll Injection:** Ratio of **1 Pre-Narrated Media Card** every **3 cards** in the main SmartScroll feed.

---

## 7. Risks & Mitigations

| Risk | Impact | Mitigation Strategy |
|---|---|---|
| **API Rate Limits** (NASA DEMO_KEY, DPLA limits) | High | Implement API key rotation and aggressive local caching (24-hr TTL). |
| **Broken Media URLs** | Medium | Run head requests during normalization; fallback to category placeholder graphics if image drops. |
| **Verbose Narratives** (APOD descriptions > 300 words) | Low | Apply a truncation filter or 1-shot LLM summarizer solely for word count control. |