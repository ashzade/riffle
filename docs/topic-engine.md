# SmartScroll: Dynamic Feed Freshness, Notable Biographies & Multi-Archive Sourcing Plan

This plan expands SmartScroll's curation engine to ensure a dynamic, fresh experience on every visit. It replaces static ordering with a **Shuffled Discovery Algorithm**, integrates **notable historical biographies**, lifts overly prescriptive domain constraints, and sources imagery across **all major public domain institutions** (Smithsonian, Met Museum, NASA, and Wikimedia Commons).

---

## User Review & Critical Decisions

> [!IMPORTANT]
> **Confirmed Strategic & Curation Adjustments**:
> - **Shuffled Discovery Algorithm**: Every visit and reload presents a newly randomized stream that intelligently interweaves high-attention trending topics with unexpected historical revelations and deep-cut anomalies, avoiding repetitive static lists.
> - **Notable Historical Biographies Permitted**: Strict bans on biographical entries are relaxed to embrace monumental historical figures (e.g. Archimedes, Hypatia of Alexandria, Ada Lovelace, Leonardo da Vinci, Mansa Musa, Ibn Battuta, Marie Curie, Eratosthenes). Living people and modern entertainment celebrity stubs remain excluded.
> - **Open Domain Boundaries**: Removed rigid category constraints; any notable historical, scientific, geographic, philosophical, or architectural breakthrough is eligible.
> - **Multi-Institutional Public Domain Media Pipeline**: Expands beyond Wikimedia to integrate public domain and open-access collections from the Smithsonian (CC0), Metropolitan Museum of Art (CC0), NASA Image Library (Public Domain), Library of Congress, and Wikimedia Commons.
> - **On-Demand Live Topic Fetching**: Periodic background queries against Wikipedia's featured and daily curated feeds (`/api/rest_v1/feed/featured/` & `/api/rest_v1/page/random/summary`) continuously introduce fresh topics into the vertical scroll stream.

---

## 1. Overview & Core Concept

### Freshness & Discovery
Instead of seeing the same opening topics on every session, users experience an organic, constantly shifting feed. The discovery algorithm seeds each session with a randomized shuffle across diverse historical epochs and scientific disciplines.

### Curatorial Inclusivity: Notable Historical Figures
History is shaped by remarkable thinkers, polymaths, and explorers. Rather than excluding biographies entirely, the engine screens for historical significance and temporal depth:
- **Eligible**: Historical figures whose achievements altered science, astronomy, navigation, mathematics, or statecraft.
- **Ineligible**: Living people, modern pop culture figures, and contemporary celebrities.

---

## 2. Dynamic Discovery Architecture & Image Sourcing

### Multi-Archive Public Domain Media Pipeline
SmartScroll expands image resolution and attribution across multiple institutional public domain APIs:
1. **Wikimedia Commons**: Global historical archives, manuscript folios, and archaeological artifacts.
2. **Smithsonian Open Access (CC0)**: Natural history specimens, early flight engineering, and anthropological relics.
3. **The Metropolitan Museum of Art Open Access (CC0)**: Ancient classical antiquities, Renaissance maps, and medieval arms.
4. **NASA Image & Video Library (Public Domain)**: Deep space imagery, planetary topography, and lunar exploration.
5. **Library of Congress**: Historical cartography, early photographs, and patent drawings.

### Dynamic Shuffled Discovery Algorithm

```
┌────────────────────────────────────────────────────────────────────────┐
│                        SESSION INITIALIZATION                          │
├────────────────────────────────────────────────────────────────────────┤
│                                                                        │
│   ┌───────────────────────────┐      ┌─────────────────────────────┐   │
│   │ Curated Core Seed Library │      │ Live Wikipedia Featured/    │   │
│   │ (Antiquity, Biographies,  │      │ On-This-Day Historical Feed │   │
│   │ Science, Expeditions)     │      │ (Daily Rolling Freshness)   │   │
│   └─────────────┬─────────────┘      └──────────────┬──────────────┘   │
│                 │                                   │                  │
│                 ▼                                   ▼                  │
│   ┌────────────────────────────────────────────────────────────────┐   │
│   │               Shuffled Discovery Blender Engine                │   │
│   │   • Randomizes epoch distribution (Ancient, Medieval, Modern)  │   │
│   │   • Balances Biographies (30%) with Inventions/Anomalies (70%) │   │
│   │   • Guarantees fresh starting topic on every page visit        │   │
│   └───────────────────────────────┬────────────────────────────────┘   │
│                                   │                                    │
└───────────────────────────────────┼────────────────────────────────────┘
                                    │ Interleaved Topic Rows
                                    ▼
┌────────────────────────────────────────────────────────────────────────┐
│                    2-AXIS STREAM (Topics ↓ / Facts →)                  │
│   • Vertical Scroll: Infinite stream of freshly blended topics         │
│   • Horizontal Swipe: 3-5 verified facts per topic with public media   │
└────────────────────────────────────────────────────────────────────────┘
```

---

## 3. Key Product Decisions & Trade-Offs

### 1. Randomized Shuffle vs. Daily Fixed Edition
- **Chosen Approach**: Session-based randomized shuffle combining a pool of 30+ curated seed topics with live random/featured queries.
- **Why**: Ensures that returning users never experience a stale opening sequence, while retaining high quality without loading delays.
- **Alternative Considered**: Daily fixed order (feels static if the user visits multiple times a day).

### 2. Notable Biographies Qualification Criteria
- **Chosen Approach**: Filter strictly against `Category:Living_people` and entertainment terms (`actor`, `singer`, `celebrity`, `pop_culture`), while accepting historical scientists, mathematicians, explorers, and ancient leaders with page views $\ge 10,000$/month and word count $\ge 1,500$.
- **Why**: Allows fascinating figures like Hypatia, Ada Lovelace, or Ibn Battuta while upholding high standards of intellectual discovery.

---

## 4. Technical Implementation Outline

1. **Notable Historical Figures Seed Additions**:
   - Add historical figures to `src/data/seedTopics.ts` (e.g., *Hypatia of Alexandria*, *Ada Lovelace*, *Leonardo da Vinci's Mechanical Inventions*, *Ibn Battuta's 73,000-Mile Journey*, *Eratosthenes*).
2. **Dynamic Shuffle Engine**:
   - Implement `shuffleTopics(topics: TopicDirectoryItem[])` in `src/services/telemetryService.ts` or a new `curationEngine.ts` utilizing a Fisher-Yates shuffle with category interleaving so no two identical categories appear back-to-back.
3. **Public Domain Multi-Archive Imagery Integration**:
   - Update `wikipediaService.ts` and `seedTopics.ts` to reference diverse public domain sources (Smithsonian CC0, Met Open Access, NASA, Wikimedia).
4. **Live Random & On-This-Day Topic Fetcher**:
   - Implement `fetchFreshRandomTopics()` querying Wikipedia's daily featured feed and random summary endpoints to continuously inject newly discovered historical events into the vertical stream.
5. **App Lifecycle Connection**:
   - Update `src/App.tsx` to initialize topics with the shuffled blender and progressively append fresh live topics as the user scrolls.
