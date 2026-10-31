### 3.1 Content Ingestion Architecture
The system operates as a stateless middleware engine interacting with public Wikimedia APIs. All outbound requests must comply with the Wikimedia API policy by declaring an identifiable `User-Agent` string.

+-----------------------------------------------------------+
|                  SmartScroll Middleware                   |
+-----------------------------------------------------------+
|     |     |
+----------------------+     |     +----------------------+
| (Category Discovery)       | (Semantic Queries)         | (Text Extraction)
v                            v                            v
+-------------------+      +-------------------+      +-------------------+
|  MediaWiki API    |      |   Wikidata API    |      |  Wikipedia REST   |
|  (Action Engine)  |      | (SPARQL Endpoint) |      |    (Parse API)    |
+-------------------+      +-------------------+      +-------------------+

### 3.2 Target Curation Sources
To automate the delivery of narrative-heavy content, the application utilizes three distinct entry paths:

#### 1. Discovery Categories (Automatic Feed Seeds)
The automatic feed loops through child entries of the following curated category groupings, segmented by narrative type:

*   **Historical Anomalies & Mysteries**
    *   `Category:Historical_mysteries`
    *   `Category:Anomalies`
    *   `Category:Lost_cities_and_towns`
    *   `Category:Ghost_ships`
*   **Scientific Phenomena & Oddities**
    *   `Category:Fringe_science`
    *   `Category:Accidental_discoveries`
    *   `Category:Unexplained_phenomena`
    *   `Category:Cryptids`
*   **Biographical Intrigue & High Drama**
    *   `Category:Lists_of_unusual_deaths`
    *   `Category:Impostors`
    *   `Category:Hermits`
    *   `Category:People_who_disappeared_mysteriously`
*   **Cultural Myths, Hoaxes, & Lore**
    *   `Category:Common_misconceptions`
    *   `Category:Mythological_objects`
    *   `Category:Literary_hoaxes`
    *   `Category:Urban_legends`

#### 2. Semantic Target Classes (Theme Feed Constraints)
When compiling user-generated thematic feeds, Wikidata results are filtered using the following structural identifiers to isolate tangible subjects from high-level academic theory:

*   `wd:Q220659` (Archaeological artifact)
*   `wd:Q11654`  (Historical monument)
*   `wd:Q5`      (Human / Biographical entity)
*   `wd:Q11446`  (Cultural artifact)

#### 3. Section Header Hooks (Text Extractor Filtering)
When evaluating the section tree of any selected article, the system matches headers against the following case-insensitive dictionary:

*   `misconception`
*   `discovery`
*   `controversy`
*   `legend`
*   `myth`
*   `purpose`
*   `hoax`
*   `legacy`
*   `curse`
*   `origin`