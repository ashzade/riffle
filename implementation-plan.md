# SmartScroll: Implementation Plan (Light NASA Editorial Architecture)

SmartScroll is an educational web application designed to hijack doomscrolling and redirect it into effortless, high-retention learning. Adapting the visual language of modern aerospace editorial design (inspired by the NASA Mars Helicopter interface reference), SmartScroll translates full-screen vertical snapping into a **light, airy, and crisp high-contrast** experience.

---

## User Review & Critical Decisions

> [!IMPORTANT]
> **Confirmed Design & Architecture Revisions**:
> - **Visual Reference Adaptation (Cards 1 & 4)**: 
>   - **Card 1 Style (Immersive Story Hook)**: Tight, bold display typography (`leading-[1.08]`), high-resolution visual imagery with light/bright treatment, outlined capsule buttons (`border border-neutral-300 hover:border-neutral-900 rounded-full text-xs uppercase tracking-widest`), subtle vertical right-rail metadata, and descriptive lower-third captioning.
>   - **Card 4 Style (High-Impact Statement & Anomaly Card)**: Vast light breathing room (`#FAFAF9` / `#FFFFFF`), a distinctive floating circular focal asset at top (e.g., high-resolution planetary disk, ancient astronomical astrolabe, Roman coin, microscope specimen), and massive statement typography with bold inline emphasis on key metrics.
> - **Light & Airy Posture**: Pure gallery whites, soft alabaster backgrounds (`#FBFBFB` and `#F5F5F4`), ink-black typography (`#111111`), delicate hairline borders (`border-neutral-200`), and zero heavy dark-mode blocks.
> - **Authentication Bypassed**: Fully friction-free guest experience with auto-assigned curatorial pseudonyms, saving saved rabbit holes and reading telemetry in the browser session.
> - **Hybrid Sourcing**: Fast local seed repository of 25+ rich historical/scientific topics paired with live Wikipedia and Wikimedia Commons fetching for search and rabbit holes.

---

## 1. Overview & Core Concept

### What It Does
SmartScroll presents an endless vertical feed of fascinating non-biographical historical and scientific topics. Every upward swipe snaps cleanly into a new revelation—from forgotten Roman administrative auctions to deep ocean trenches and cosmic anomalies. Users can explore verbatim primary extracts, tap inline rabbit holes to pivot topics, and monitor real-time attention velocity metrics.

### Key Value & Experience
- **Dopamine Redirection**: Replaces aimless social media scrolling with structured, bite-sized historical and scientific breakthroughs.
- **Encyclopedic Authenticity**: Zero generative AI text hallucination; all text is sourced directly from verified encyclopedic records and Wikimedia Commons.
- **Architectural Elegance**: Combines high-fashion magazine whitespace with mobile-native vertical snap ergonomics.

---

## 2. User Experience & Visual Design

### The Revised 4 Card Archetypes (NASA Light Editorial)

```
┌────────────────────────────────────────┐   ┌────────────────────────────────────────┐
│ [≡]                              [ ⚲ ] │   │ [≡]                              [ ⚲ ] │
│                                        │   │                                        │
│ The Antikythera                        │   │                   ┌─────────┐          │
│ Mechanism                              │   │                   │    ●    │          │
│ Unveiled                               │   │                   │ (SPHERE)│          │
│                                      │ │   │                   └─────────┘          │
│ [ EXPLORE ARTIFACT ▷ ]               │ │   │                                        │
│                                      │ │   │ If the Antikythera                     │
│ ┌──────────────────────────────────┐ │ │   │ mechanism was able                     │
│ │                                  │ │T│   │ to predict eclipse                     │
│ │   [ HIGH-KEY IMMERSIVE MEDIA ]   │ │O│   │ cycles, it preceded                    │
│ │   (Clean crop with light scrim)  │ │P│   │ similar clockwork by                   │
│ │                                  │ │I│   │ **over 1,000 years**.                  │
│ └──────────────────────────────────┘ │C│   │                                        │
│ Recovered from a shipwreck off Greece, │   │                                        │
│ this 2,000-year-old bronze computer  │ │   │                                        │
│ calculated astronomical positions.   │ │   │                                        │
│ [ SCROLL ▽ ]                         │ │   │ [ BRANCH OFF: HELLENISTIC SCIENCE ▷ ]  │
└────────────────────────────────────────┘   └────────────────────────────────────────┘
 [ CARD 1 STYLE: IMMERSIVE NARRATIVE HOOK ]   [ CARD 4 STYLE: BIG STATEMENT & METRIC ]
```

1. **Card 1 Style: Immersive Narrative Story Hook**
   - **Header**: Minimal hamburger menu (`[≡]`) + subtle search icon (`[⚲]`).
   - **Headline**: High-impact, tightly spaced display typography (`text-3xl md:text-5xl font-medium tracking-tighter leading-[1.05] text-neutral-950`).
   - **Primary Action**: Outlined capsule pill button (`border border-neutral-300 hover:border-neutral-900 rounded-full px-5 py-2 text-xs font-semibold uppercase tracking-wider`).
   - **Media Container**: Framed high-resolution imagery with soft neutral border and subtle shadow.
   - **Vertical Edge Rail**: Clean 90-degree rotated typography along the right edge indicating category (`ANTIQUITY`, `ASTROPHYSICS`, `DEEP ARCHAEOLOGY`).
   - **Lower Third**: Verbatim narrative snippet + clean `[ SCROLL ▽ ]` prompt.

2. **Card 4 Style: Big Statement & Anomaly Card**
   - **Visual Anchor**: Floating circular badge or spherical render at the top (e.g., Mars, Europa, golden medallion, astronomical compass).
   - **Statement Typography**: Large, airy, highly legible geometric prose (`text-2xl md:text-4xl font-normal leading-[1.3] text-neutral-900`), with key statistical or conceptual breakthroughs formatted in bold (`<strong className="font-bold text-neutral-950">`).
   - **Breathing Room**: Deep white margins (`px-8 md:px-14 py-12`), giving maximum impact to the single truth.
   - **Tangential Rabbit Hole**: Inline trigger button to branch immediately down that specific research line.

3. **Card 2 Style: Historical Twist & Debate Card**
   - Clean archival quote formatting with elegant drop cap, citation tally (`42 Verified Sources · 1,204 Revisions`), and reader telemetry strip.

4. **Card 3 Style: Media Spotlight & Discovery Console**
   - High-resolution artifact or technical schematic with an expandable curatorial provenance drawer and embedded category chips.

### Typography, Color & Spacing System
- **Backgrounds**: Soft Alabaster (`#FBFBFB`), Pure Card White (`#FFFFFF`), Stone Divider Hairlines (`#E7E5E4`).
- **Foreground / Text**: Pure Ink Charcoal (`#111111`), Muted Body (`#44403C`), Subdued Rail/Caption (`#78716C`).
- **Font Stack**:
  - *Display Headlines*: Clean modern geometric display sans with tight tracking (`-0.03em`) and tight leading (`1.05–1.15`).
  - *Statement / Quote Body*: Geometric sans with relaxed line height (`1.35–1.5`).
  - *Data & Telemetry*: Monospace figures (`tabular-nums font-mono`).
- **Pill & Button Aesthetic**: Outlined pills with 1px border, rounded-full geometry, uppercase micro-labels (`tracking-widest text-[11px] font-semibold`), mirroring the NASA Ingenuity interface controls.

---

## 3. Key Product Decisions & Trade-Offs

### 1. Light NASA Aesthetic vs. Dark Mode Default
- **Chosen Approach**: Crisp, high-key light aesthetic with pure whites, gentle alabaster tones, and razor-sharp black ink typography.
- **Why**: Perfectly aligns with your direction: taking the spatial confidence, bold typography, and outlined capsule buttons from Cards 1 & 4 while avoiding dark surfaces for an airy, welcoming daytime educational experience.

### 2. Snap-Scroll Interaction & Viewport Math
- **Chosen Approach**: CSS scroll-snap (`snap-y snap-mandatory`) with mobile full-viewport framing (`h-[100dvh]`) and desktop constrained centered gallery width (`max-w-[480px]` or widescreen dual-mode with sidebar).
- **Why**: Keeps the addictive, tactile flick-and-snap feel of TikTok and Instagram Stories while maintaining a focused, distraction-free reading column.

### 3. Outlined Capsule Controls vs. Pill Badges
- **Chosen Approach**: Outlined pill buttons for interactive actions (`[ EXPLORE ▷ ]`, `[ SCROLL ▽ ]`, `[ BRANCH OFF ▷ ]`), while informational metadata remains clean, unboxed text.
- **Why**: Honors the NASA reference's button language without violating the zero-pill static metadata constitution.

---

## 4. Technical Architecture & Component Structure

```
┌────────────────────────────────────────────────────────────────────────┐
│                 SmartScroll Application Shell (App.tsx)                │
├────────────────────────────────────────────────────────────────────────┤
│                                                                        │
│  ┌───────────────────────┐  ┌──────────────────────────────────────┐   │
│  │   Top Minimal Bar     │  │    Slide-Out Topic Search Drawer     │   │
│  │   (Hamburger & Brand) │  │    (Dynamic Trending Chips)          │   │
│  └───────────┬───────────┘  └──────────────────┬───────────────────┘   │
│              │                                 │                       │
│              ▼                                 ▼                       │
│  ┌─────────────────────────────────────────────────────────────────┐   │
│  │            FeedContainer (h-[100dvh] snap-y snap-mandatory)     │   │
│  │                                                                 │   │
│  │   ┌─────────────────────────────────────────────────────────┐   │   │
│  │   │  NarrativeHookCard (Card 1 Style: Media, Rail, Pill CTA)│   │   │
│  │   ├─────────────────────────────────────────────────────────┤   │   │
│  │   │  StatementTwistCard (Card 4 Style: Sphere, Big Text)    │   │   │
│  │   ├─────────────────────────────────────────────────────────┤   │   │
│  │   │  MediaSpotlightCard (Curatorial Provenance & Zoom)      │   │   │
│  │   ├─────────────────────────────────────────────────────────┤   │   │
│  │   │  RabbitHoleBridgeCard (Inline Branch-Off Pivot)         │   │   │
│  │   └─────────────────────────────────────────────────────────┘   │   │
│  │                                                                 │   │
│  │   • Rolling Prefetch Queue (10 upcoming cards)                  │   │
│  │   • In-Memory Dwell Observer & Attention Velocity Tracker       │   │
│  └─────────────────────────────────┬───────────────────────────────┘   │
│                                    │                                   │
└────────────────────────────────────┼───────────────────────────────────┘
                                     │
                                     ▼
┌────────────────────────────────────────────────────────────────────────┐
│                      DATA & EXTRACTION SERVICES                        │
├────────────────────────────────────────────────────────────────────────┤
│  • seedTopics.ts (25+ Deep Non-Bio Historical & Scientific Topics)    │
│  • wikipediaService.ts (Live MediaWiki JSON API & Commons Parser)      │
│  • telemetryService.ts (Dwell time calculator & Attention Velocity)    │
└────────────────────────────────────────────────────────────────────────┘
```

### Planned Source Structure
- `src/index.css`: Tailwind v4 configuration, custom typography scaling, scroll-snap utilities, and light theme tokens.
- `src/data/seedTopics.ts`: Curated topics (Antikythera Mechanism, Voynich Manuscript, Roman Empire Auction, Tunguska Event, Kola Superdeep Borehole, Lake Vostok, Great Molasses Flood, Library of Alexandria, etc.).
- `src/services/wikipediaService.ts`: Live MediaWiki API caller with section extractors (misconceptions, controversies, trivia) and non-biography validation.
- `src/services/telemetryService.ts`: Dwell timer and interaction tracker calculating real-time Attention Velocity scores.
- `src/components/FeedContainer.tsx`: 60fps vertical snapping scroll container with wheel, touch, and keyboard bindings (`↑`/`↓`/`Space`).
- `src/components/cards/NarrativeHookCard.tsx`: Card 1 inspired design with high-impact headline, framed media, vertical category rail, and outlined pill button.
- `src/components/cards/StatementTwistCard.tsx`: Card 4 inspired design with floating spherical visual anchor, massive statement typography with bolded metrics, and branch-off trigger.
- `src/components/cards/MediaSpotlightCard.tsx`: Archival media inspection with provenance and CC-BY attribution.
- `src/components/cards/RabbitHoleCard.tsx`: Inter-topic bridge with branching pathway preview.
- `src/components/SearchDrawer.tsx`: Minimal slide-down search console with trending high-depth topics.
- `src/components/ArticleModal.tsx`: In-app reader for full verbatim encyclopedic deep-dives.

---

## 5. Execution Steps

1. **Styling & Typographic Foundations**: Set up the light, airy color variables and geometric sans display typography in `src/index.css`.
2. **Curated Seed Catalog**: Assemble comprehensive seed data in `src/data/seedTopics.ts` covering ancient engineering, natural anomalies, lost civilizations, and scientific paradoxes.
3. **Wikipedia & Commons Integration**: Build `src/services/wikipediaService.ts` for live fallback, dynamic topic searching, and CC-BY attribution.
4. **Card Archetypes (Cards 1 & 4 focus)**: Implement `NarrativeHookCard` and `StatementTwistCard` strictly matching the NASA editorial reference with light styling.
5. **Snap-Scroll Feed Container**: Build `FeedContainer` with rolling prefetch buffer, keyboard navigation, touch gesture support, and dwell-time tracking.
6. **Search & Branching Navigation**: Connect the search drawer and inline "Branch Off" triggers to seamlessly pivot the infinite feed.
7. **Verification & Audit**: Run `compile_applet`, verify responsive ergonomics across mobile and desktop, and validate zero dead clicks.
