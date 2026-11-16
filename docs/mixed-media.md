# Revised Implementation Plan: Infinite Scroll Growth & Mixed-Media Fact Cards

## 1. System Architecture: How the Topic List Grows

### 1.1 Vertical Growth (Infinite Scrolling Down)
The list of topics is **never fixed**; it grows continuously as the user scrolls:
1. **Initial Seed + Server Pool**: The app initializes with curated high-retention baseline topics (`SEED_TOPICS`), merged with the server's dynamic content pool (`data/contentPool.json`).
2. **Dynamic Server Harvesting (`server/contentPool.ts`)**: The backend continuously harvests Wikipedia articles across 17 categories in the 4 narrative groups, maintaining a rolling pool of 80–120 fresh articles with 24-hour evict-oldest rotation.
3. **Infinite Client Loading (`handleLoadMoreTopics` in `src/App.tsx`)**:
   - When the user scrolls within 2 cards of the bottom, the client sends `seenIds` to `POST /api/feed`.
   - The server delivers unseen cards matching the PRD Hook Zone (Slots 1–5) and Category Multiplexing (Slot 6+).
   - If the server pool is exhausted, the client automatically triggers live Wikipedia category discovery (`fetchDiscoveryTopics`) and archival discovery (`fetchRandomHistoricalTopics`), dynamically appending newly resolved topics to the feed without ever hitting a paywall or bottom wall.

### 1.2 Horizontal Growth (Swiping Right for Facts)
- As the user swipes right through a topic's facts, approaching the right edge triggers `handleLoadMoreFactsForTopic`.
- The client calls `fetchAdditionalFacts()` in `src/services/wikipediaService.ts` to fetch additional sections and insights live from Wikipedia.

---

## 2. The Mixed-Media Defect: Why Fact Cards Were Text-Only

1. **Suppression in `TopicRow.tsx`**: `TopicRow.tsx` was configured with `suppressMedia` that checked if any earlier card had the same media key. Because `src/services/feedService.ts` passed `card.imageUrl` from Card 0 to all fact cards, every fact card was flagged as a duplicate, forcing `isTextOnly = true`.
2. **Missing Per-Fact Media**: Neither seed fact cards nor dynamically discovered fact cards were assigned individual, distinct media assets.

---

## 3. Implementation Solution: Mixed Media for Both Seeded and Infinitely Growing Topics

### 3.1 Multi-Image Gallery Harvesting for Dynamic Topics
* **Server Harvester (`server/contentPool.ts`)**:
  - Update `fetchWikipediaCard()` to query the page's image gallery via MediaWiki API (`prop=images&imlimit=10` and `prop=imageinfo&iiprop=url|mime|extmetadata`).
  - Filter out UI icons, logos, and flags (`ambox`, `disambig`, `edit-clear`, `crystal_clear`).
  - Pair each harvested fact in `card.facts` with a distinct archival image, schematic diagram, or artifact photo from the article.
* **Live Discovery Harvester (`src/services/wikipediaService.ts`)**:
  - In `fetchAdditionalFacts()` and `fetchDiscoveryTopics()`, query the page's images and attach unique media payloads to dynamic fact cards.

### 3.2 Seed Topics Media Enrichment (`src/data/seedTopics.ts`)
* Populate distinctive, verified public domain / CC archival images across all seed topic fact cards:
  - *Antikythera Mechanism*: 3D X-ray tomography gear reconstruction, Fragment B inscription scan, epicyclic gear train schematic, Greek shipwreck bronze statue.
  - *Voynich Manuscript*: Folio 20r (botanical chimera), Folio 67v (astronomical zodiac medallion), Folio 78r (balneological miniature nymphs).
  - *Didius Julianus*: Imperial sestertius coin portrait, Castra Praetoria fortress relief, Circus Maximus excavation diagram.
  - *Tunguska Event*: 1927 Kulik expedition fallen forest photo, microscopic meteoritic silicate spherule scan, Irkutsk seismic barograph trace.
  - *Kola Superdeep Borehole*: Uralmash-15000 drilling derrick photograph, 12km basalt core sample micrograph.
  - *Mary Celeste*: Brigantine deck blueprint, Admiralty court inquiry record, Gibraltar harbor archival photo.

### 3.3 Text-Only as Fallback (every card gets at least an image)
* Rule (supersedes the former ~75/25 cadence): every card should carry at least an image. `text_dominant` is **not** a pacing percentage — it is purely the fallback for cards with no usable media at all.
* `applyTextOnlyFallback` (in `src/utils/mediaCadence.ts`, applied in `contentPool.ts`, `feedService.ts`, and `wikipediaService.ts`) marks media-less cards `text_dominant` and leaves every card with an image (any tier) or a video untouched.
* It also repairs legacy data: cards demoted by the old cadence that retained their image as a background wash are promoted back to image cards.
* The media upgrade loop (`isUpgradeCandidate`) re-resolves text-only and tier-4 cards, so fallback cards converge toward real media over time.

### 3.4 Removing Media Suppression in `TopicRow.tsx`
* Refactor `suppressMedia` in `TopicRow.tsx`:
  - When a fact card carries its own distinct media asset, it is **never** suppressed.
  - Only suppress media if a card literally shares the exact identical URL with the immediately preceding card.

---

## 4. Verification Plan

1. **Infinite Scroll Growth Verification**:
   - Scroll down vertically through multiple topic cards; verify that the feed fetches new items from `/api/feed` and live Wikipedia discovery without interruption.
2. **Mixed-Media Fact Swiping Verification**:
   - Swipe horizontally across both seeded topics (e.g. Antikythera, Voynich) and newly discovered topics.
   - Verify that fact cards with media display their own unique archival photography, diagrams, or video clips with the media viewer.
   - Verify that text-dominant cards appear only where no usable media exists (never a fixed share).
3. **Player Controls Integrity**:
   - Ensure native OS video controls and YouTube player embeds remain fully visible with 16:9 aspect ratio and zero cutoff.
