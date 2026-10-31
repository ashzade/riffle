# SmartScroll: 2D Spatial Topic & Fact Exploration Plan

This plan restructures SmartScroll into an intuitive **2-Axis Cartesian Navigation Matrix**:
- **Vertical Axis (Y-Axis / Scroll Up & Down)**: Introduces distinct historical and scientific **Topics** (Topic 1, Topic 2, Topic 3...).
- **Horizontal Axis (X-Axis / Swipe Left & Right)**: Deep-dives into the current topic, beginning with the **Topic Hook** (Image + Narrative Blurb) followed by an endless carousel of **High-Impact Fact Cards** (Fact 1, Fact 2, Fact 3...).
- **Progressive Loading in Both Dimensions**: Scrolling down continuously fetches new topics; swiping right continuously generates/loads further verified facts on the active topic.

---

## User Review & Critical Decisions

> [!IMPORTANT]
> **Key Architecture Decisions**:
> - **2-Axis Gesture Model**: 
>   - Vertical gestures (`Wheel`, `Touch Y`, `ArrowUp`/`ArrowDown`) control the topic dimension.
>   - Horizontal gestures (`Touch X`, `ArrowLeft`/`ArrowRight`, or horizontal wheel) control the fact dimension.
> - **Spatial UI Affordance**: Clear, minimalist spatial indicators to make the interaction model self-evident on landing:
>   - Bottom right/center horizontal step dots or fact counter (`Topic Overview` · `Fact 1` · `Fact 2 ▷`).
>   - Subtle horizontal edge peek or arrow hint (`Swipe for Facts →`) and vertical snap indicator (`Next Topic ▽`).
> - **Light, Airy NASA Typography Maintained**: Clean sans typography, generous whitespace, zero pill containers for metadata, and zero decorative orbs/spheres.

---

## 1. Overview & Core Concept

### What It Does
Instead of a single 1D vertical feed where formats mix unpredictably, each topic forms a clean horizontal carousel. A user lands on a topic's primary narrative card with its authentic public domain photo and concise hook. Swiping horizontally flips through striking statement fact cards specific to that subject. Scrolling down advances to an entirely fresh topic domain.

### User Value
- **Cognitive Clarity**: Users always know where they are: *down for new subject*, *right for deeper facts*.
- **Personalized Depth**: Casual readers can flick vertically to browse topics; curious readers can dive horizontally through 5+ bizarre facts about a specific anomaly.

---

## 2. User Experience & Spatial Design

### The 2D Cartesian Matrix

```
┌──────────────────┐      ┌──────────────────┐      ┌──────────────────┐
│ TOPIC 1 HOOK     │ ───► │ TOPIC 1: FACT 1  │ ───► │ TOPIC 1: FACT 2  │ ───► [...]
│ [Image + Blurb]  │ ◄─── │ [Statement Card] │ ◄─── │ [Statement Card] │
└────────┬─────────┘      └──────────────────┘      └──────────────────┘
         │ (Scroll Down)
         ▼
┌──────────────────┐      ┌──────────────────┐      ┌──────────────────┐
│ TOPIC 2 HOOK     │ ───► │ TOPIC 2: FACT 1  │ ───► │ TOPIC 2: FACT 2  │ ───► [...]
│ [Image + Blurb]  │ ◄─── │ [Statement Card] │ ◄─── │ [Statement Card] │
└────────┬─────────┘      └──────────────────┘      └──────────────────┘
         │ (Scroll Down)
         ▼
       [...]
```

### Visual Cues & Spatial Affordances
1. **Top Bar Indicator**:
   - Left: Menu trigger (`[≡]`)
   - Center/Right: Category tag and clean step indicator (e.g., `Antikythera Mechanism · Overview` or `Antikythera Mechanism · Fact 2 of 4`)
   - Bookmark button on right.
2. **Horizontal Fact Carousel Navigation**:
   - Subtle left/right chevron buttons on desktop hover or tap.
   - Clean horizontal progress indicator at the bottom (e.g., segmented hairline or unboxed step text `Swipe for facts →`).
3. **Vertical Topic Navigation**:
   - Clean bottom button: `Next Topic ▽` ensuring users know another full topic awaits below.
4. **Card Formats per Topic**:
   - **Card 0 (Topic Hook)**: The narrative card with framed authentic historical/scientific media, tight architectural display title, and context narrative.
   - **Cards 1+ (Fact Stream)**: High-impact statement cards with bolded statistical/anecdotal highlights, large airy typography, and Wikipedia reference links.

---

## 3. Key Technical Decisions & Data Flow

### 1. Bidirectional Infinite Prefetching
- **Vertical Stream**: A master list of `TopicDirectoryItem` objects. When the user scrolls within 2 topics of the bottom, the engine prefetches the next batch of 5 topics (from the seed database and live Wikipedia search API).
- **Horizontal Stream**: Each topic maintains an expanding array of fact cards. When the user approaches the last loaded fact card on the active topic, the engine queries the MediaWiki section API (extracting `== Anecdotes ==`, `== Misconceptions ==`, `== Historiography ==`) to append new fact cards on the fly.

### 2. Scroll Physics & Gesture Isolation
- Native CSS Scroll Snap:
  - Vertical container: `h-[100dvh] overflow-y-scroll snap-y snap-mandatory`
  - Each topic row: `w-full h-[100dvh] overflow-x-scroll snap-x snap-mandatory flex`
  - Each card: `min-w-full w-full h-[100dvh] snap-center shrink-0`
- Touch gesture isolation prevents diagonal scrolling misfires: vertical swipes snap between topics, horizontal swipes snap between cards within that topic.

### 3. Keyboard Navigation
- `ArrowDown` / `J`: Advance to next topic.
- `ArrowUp` / `K`: Return to previous topic.
- `ArrowRight` / `L`: Advance to next fact within current topic.
- `ArrowLeft` / `H`: Return to previous fact / overview.

---

## 4. Technical Architecture Diagram

```
┌────────────────────────────────────────────────────────────────────────┐
│                        SmartScroll Matrix (App.tsx)                    │
├────────────────────────────────────────────────────────────────────────┤
│                                                                        │
│  ┌──────────────────────────────────────────────────────────────────┐  │
│  │     Vertical Topic Snap Container (snap-y snap-mandatory)        │  │
│  │                                                                  │  │
│  │   ┌──────────────────────────────────────────────────────────┐   │  │
│  │   │ Topic Row 0 (snap-start h-[100dvh])                      │   │  │
│  │   │  Horizontal Fact Snap Container (snap-x snap-mandatory)  │   │  │
│  │   │  ┌──────────────┐  ┌──────────────┐  ┌──────────────┐    │   │  │
│  │   │  │ Card 0: Hook │  │ Card 1: Fact │  │ Card 2: Fact │... │   │  │
│  │   │  └──────────────┘  └──────────────┘  └──────────────┘    │   │  │
│  │   ├──────────────────────────────────────────────────────────┤   │  │
│  │   │ Topic Row 1 (snap-start h-[100dvh])                      │   │  │
│  │   │  Horizontal Fact Snap Container (snap-x snap-mandatory)  │   │  │
│  │   │  ┌──────────────┐  ┌──────────────┐  ┌──────────────┐    │   │  │
│  │   │  │ Card 0: Hook │  │ Card 1: Fact │  │ Card 2: Fact │... │   │  │
│  │   │  └──────────────┘  └──────────────┘  └──────────────┘    │   │  │
│  │   └──────────────────────────────────────────────────────────┘   │  │
│  │                                                                  │  │
│  │   • Vertical Infinite Prefetcher (appends new topics)            │  │
│  │   • Horizontal Progressive Loader (extracts deeper facts)        │  │
│  └──────────────────────────────────────────────────────────────────┘  │
│                                                                        │
└────────────────────────────────────────────────────────────────────────┘
```

---

## 5. Implementation Steps

1. **Data Model Refinement**: Update `TopicDirectoryItem` so each topic has 3–5 dedicated fact cards in `src/data/seedTopics.ts` spanning specific historical twists, misconceptions, and fluid dynamics/astronomical measurements.
2. **`TopicRow` Horizontal Carousel Component**: Create `src/components/TopicRow.tsx` handling horizontal snap scrolling, fact progress pills/dots, swipe navigation hints, and dynamic fact expansion.
3. **`FeedContainer` 2D Navigation Engine**: Upgrade `src/components/FeedContainer.tsx` to orchestrate vertical topic snapping with active row index tracking and keyboard shortcuts (`↑`/`↓` for topics, `←`/`→` for facts).
4. **Visual Spatial Cues**: Add clear, minimalist direction hints:
   - On Card 0: an explicit `Explore Facts →` pill and preview dots.
   - On Fact Cards: `Fact X of Y` indicator and `Next Topic ▽` shortcut.
5. **Bidirectional Prefetching**: Connect live Wikipedia fetching to progressively stream both new topic rows (vertically) and additional section extracts (horizontally).
6. **Testing & Verification**: Run `compile_applet` and test responsiveness across touch, mouse wheel, and keyboard.
