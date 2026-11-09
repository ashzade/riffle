# SmartScroll Implementation Plan

## Technical Architecture Overview

```
┌────────────────────────────────────────────────────────────────────────┐
│                        Backend Parsing Pipeline                        │
│ ┌────────────────┐    ┌───────────────────┐    ┌────────────────────┐ │
│ │ Raw Content    │ ──►│ NLP Structuring & │ ──►│ Media Context      │ │
│ │ (Wikipedia API)│    │ Chronology Engine │    │ Filtering & Binding│ │
│ └────────────────┘    └───────────────────┘    └────────────────────┘ │
└───────────────────────────────────────────────────┬────────────────────┘
                                                    │ Structured Story Payload
┌───────────────────────────────────────────────────▼────────────────────┐
│                        Frontend Application (UI/UX)                    │
│ ┌────────────────┐    ┌───────────────────┐    ┌────────────────────┐ │
│ │ Top Category   │    │ Dynamic Card Deck │    │ Shared Canvas      │ │
│ │ & Progress Bar │    │ & Media Container │    │ Rendering Engine   │ │
│ └────────────────┘    └───────────────────┘    └────────────────────┘ │
└────────────────────────────────────────────────────────────────────────┘
```

---

## Task 1: Content Parsing & Narrative Structuring

### 1.1 Chronology & Logic Engine
* **Temporal Entity Extraction:** Parse incoming topic text for temporal metadata (dates, years, chronological keywords like *before*, *subsequently*, *later*).
* **Sequential Ordering Algorithm:** Sort extracted facts into a deterministic narrative arc:
  $$\text{Background / Origin} \longrightarrow \text{Key Event / Core Finding} \longrightarrow \text{Outcome / Impact}$$
* **Sentence Completion & Chunking Guardrails:**
  * Enforce maximum card character limits (160–220 chars).
  * Enforce complete semantic boundaries: do not split cards mid-clause or between linked subject-verb pairs.

---

## Task 2: Engagement & Retention Loops

### 2.1 Key Takeaway / Summary Card
* **Card Placement:** Inject dynamically as the final card ($N+1$) of every topic deck.
* **Content Structure:**
  * 3 bulleted key takeaways extracted via backend summarization.
  * Estimated total topic read time (e.g., `⏱ 45 sec read`).
  * `Next Topic →` action trigger.

### 2.2 Shareable Story Card Engine
* **Export Action:** Add a share button (`↗ Share`) to the media/card container.
* **Canvas Renderer:** Utilize `html2canvas` or `@vercel/og` to render a clean, high-resolution 9:16 portrait image containing:
  * Selected card text block.
  * Contextual background media or branded gradient.
  * SmartScroll watermark logo and quick-link QR code.
* **Native Web Share API Integration:**
  ```javascript
  async function shareStoryCard(cardElement) {
    const blob = await generateImageBlob(cardElement);
    const file = new File([blob], 'smartscroll-story.png', { type: 'image/png' });
    
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({
        files: [file],
        title: 'SmartScroll Story',
        text: 'Check out this takeaway on SmartScroll!'
      });
    }
  }
  ```

---

## Task 3: Media Relevance Binding & Quality Filtering

### 3.1 Contextual Asset Binding
* **Sentence-Level Keyword Mapping:** Map specific visual keywords within a card text payload directly to image/video metadata tags (e.g., matching text containing *"1901 experiment"* to historical lab photographs rather than generic stock graphics).
* **Resolution & Quality Threshold Filter:** Reject image and video assets with dimensions below $800 \times 600\text{px}$ or contrast ratios that fail legibility checks.

### 3.2 Abstract Fallback Generator
* When high-relevance media is missing or fails licensing checks, automatically generate styled thematic gradient backgrounds (CSS mesh gradients) tied to the topic's category tag.

---

## Task 4: Topic Discovery & Navigation State

### 4.1 Top Header & Category Badges
* Dock a persistent top header featuring:
  * **Category Tag Pill:** `[ History ]`, `[ Science ]`, or `[ Pop Culture ]`.
  * **Topic Title & Save/Bookmark Toggle:** Instant visual confirmation of context.

### 4.2 Up Next Transition & State Persistence
* **End-of-Deck Auto-Preview:** Upon reaching the final card of a deck, swipe left/up reveals a teaser card for the next recommended topic stack.
* **State Manager (LocalStorage / Redux / Zustand):**
  ```json
  {
    "topic_history": {
      "topic_id_101": { "last_index": 3, "completed": false },
      "topic_id_102": { "last_index": 5, "completed": true }
    }
  }
  ```
  Users returning to a previously viewed topic seamlessly resume at their exact saved slide index.
