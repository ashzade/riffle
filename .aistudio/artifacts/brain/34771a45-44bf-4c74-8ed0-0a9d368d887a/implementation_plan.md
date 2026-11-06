# Structured Narrative Progression for Fact Cards

Establishes an organic, chronological, and causal narrative arc for horizontal fact cards across every topic in SmartScroll. Every topic begins with a compelling high-impact hook overview, followed by a dynamic, flexible progression tailored to its genre (Biographical, Historical Event, Scientific Phenomenon, or Cultural/Artifact Lore). Topics are not constrained to a fixed 5-card count; they expand dynamically to include multiple cards per stage (e.g., multiple genesis moments, detailed evidence steps, multiple turning points, and layered legacy aftermath) whenever rich content exists, completely free of cluttering tags.

---

## User Review & Critical Decisions

> [!IMPORTANT]
> The following decisions were confirmed with the user:
>
> - **Card Sequence Flow**: Card 0 functions as the high-impact thesis/hook, followed by horizontal fact cards organized in a chronological or causal progression from origins to lasting legacy.
> - **Uncapped Card Counts & Multi-Card Stages**: Topics are not limited to 5 cards. When rich historical or scientific material exists, a topic can feature 6, 8, 10, or more cards, with multiple cards per narrative stage (e.g., multiple childhood/origins cards, multiple evidence/mechanics cards, multiple conflict/climax cards, multiple legacy cards).
> - **Genre Architecture**: Narrative frameworks are tailored by topic category rather than forcing a rigid generic timeline onto distinct subject types (e.g., people follow life stages, events follow incident arcs, objects follow discovery-to-mechanics arcs).
> - **Zero-Tag Visual Discipline**: Category and stage tags remain completely hidden in the UI. The reader experiences the narrative flow organically through prose and pacing without artificial badges.

---

## 1. Overview & Core Concept

### What It Does
When a reader navigates horizontally through a topic's cards, the facts unfold like a chapter in a high-caliber biography or longform investigative report. Instead of jumping abruptly between adulthood, childhood, and disconnected trivia, the reader moves through an organic, variable-length sequence:
1. **The Hook (Card 0)**: The iconic identity and why this subject captivates history or science.
2. **Genesis & Formative Context (1 to 3+ Cards)**: Formative roots, childhood, early education, intellectual influences, or catalyzing conditions.
3. **The Crucible & Breakthrough (1 to 3+ Cards)**: The pivotal breakthrough, invention, voyage, or discovery unfolding stepwise.
4. **Anatomy & Deep Evidence (1 to 3+ Cards)**: Gearwork, mathematical proofs, physical measurements, architectural plans, or eyewitness logs.
5. **Conflict & Climax (1 to 2+ Cards)**: Resistance, high-stakes controversy, physical crisis, battle, or dramatic turning point.
6. **Resonance & Legacy (1 to 3+ Cards)**: Immediate aftermath, historical rehabilitation, modern scientific scans, and enduring cultural impact.

### Target Audience & Persona
Curious, intellectually engaged readers who want high-density knowledge without superficial trivia fragmentation. They value narrative depth, storytelling rhythm, and contextual coherence.

### Key Value Delivered
Eliminates narrative whiplash (e.g., Ada Lovelace's cards jumping from general computing back to Lord Byron's marriage and infant illness) while giving rich topics room to breathe—allowing complex lives, multi-phase expeditions, and intricate mechanisms to present their full story without being artificially truncated to 5 facts.

---

## 2. User Experience & Visual Design

### Key User Flows

```
[ Vertical Feed Scroll ]
           │
           ▼
[ Topic Hook Card (Card 0) ]
   Bold Hook + Lead Image/Video
           │
           │ (User taps "Next fact >" or swipes horizontally)
           ▼
[ Stage 1: Genesis & Origins (1+ cards) ]
   • Family roots, childhood environment, early curiosity
   • Mentors, initial commissions, or historical preconditions
           │
           ▼
[ Stage 2: Crucible & Breakthrough (1+ cards) ]
   • The core invention, departure on expedition, or initial hypothesis
   • Trials, iterations, mathematical formulation, or voyage legs
           │
           ▼
[ Stage 3: Anatomy & Deep Evidence (1+ cards) ]
   • Mechanical gearwork, carbon dating, chemical core samples, manuscript script
   • (Alternates with text-dominant cards under the 75/25 pacing rhythm)
           │
           ▼
[ Stage 4: Conflict, Climax & Crisis (1+ cards) ]
   • Political backlash, drilling thresholds, atmospheric explosion, assassination
           │
           ▼
[ Stage 5: Resonance & Modern Legacy (1+ cards) ]
   • Reassessment by history, 3D tomographic scanning, planetary defense, modern code
           │
           ▼
[ "Next Topic v" or wrap to vertical feed ]
```

### Visual Identity & Theme
- **Clean Editorial Typography**: Minimalist Swiss/editorial layout (`font-display` serif/sans pairings on `#FBFBFB` backdrop).
- **Zero-Tag Restraint**: All pill badges and category capsules remain removed. The text and archival imagery command the full viewport.
- **Dynamic Pacing (75/25 Cadence)**: Three visual statement cards featuring distinct Wikimedia gallery archives alternating with one text-dominant typographic card, giving the reader visual breathing room while maintaining narrative momentum across any number of cards.
- **Continuous Zero-Shift Navigation**: The unified `TopicCardFooter` remains pinned across horizontal swipes so readers can comfortably tap "Next fact >" through 6, 8, or 12 cards without button shifts.

---

## 3. Key Product Decisions & Narrative Frameworks

### Flexible Multi-Card Stage Architecture

Rather than a rigid 1-card-per-stage restriction, the engine enforces **Stage Monotonicity** with **Dynamic Depth**:

$$\text{Stage}(\text{Card}_i) \le \text{Stage}(\text{Card}_{i+1})$$

A topic with profound archival depth can allocate multiple cards within any stage:

```
┌─────────────────────────────────────────────────────────────────────────────┐
│ 1. BIOGRAPHICAL INTRIGUE (e.g., Ada Lovelace, Hypatia, Ibn Battuta)         │
│    • Card 0 (Hook): The historical zenith & why their mind matters          │
│    • Genesis (2–3 Cards):                                                   │
│      - Parentage & childhood environment (e.g. Lord Byron & Annabella)      │
│      - Formative education, illness, assiduous mathematics study            │
│      - Meeting mentors (e.g. Mary Somerville, meeting Charles Babbage at 17)│
│    • Crucible & Breakthrough (2–3 Cards):                                   │
│      - First encounters with the Difference Engine & mechanical computing   │
│      - Translating Luigi Menabrea’s French treatise on the Analytical Engine│
│      - Formulating Note G: the step-by-step algorithm for Bernoulli numbers │
│    • Anatomy & Vision (1–2 Cards):                                          │
│      - The concept of "poetical science": machines processing any symbols   │
│      - Foreseeing algorithmic music and graphics a century ahead of time    │
│    • Crisis / Struggle (1 Card):                                            │
│      - Personal health battles, social constraints, early death at 36       │
│    • Resonance & Legacy (1–2 Cards):                                        │
│      - Rediscovery by Alan Turing in 1950 during early computer architecture│
│      - US Department of Defense naming the Ada programming language         │
├─────────────────────────────────────────────────────────────────────────────┤
│ 2. HISTORICAL MYSTERIES & EVENTS (e.g., Tunguska, Roman Empire Auction)     │
│    • Card 0 (Hook): The dramatic anomaly, catastrophe, or bizarre moment   │
│    • Context & Genesis (1–2 Cards): The historical setting immediately prior│
│    • The Incident Unfolding (2 Cards): Eyewitness logs, blast wave, shock   │
│    • The Investigation (2 Cards): Expeditions, swamp excavations, archive digs│
│    • Anomalies & Physical Evidence (1–2 Cards): Airburst physics, missing rock│
│    • Modern Assessment & Legacy (1–2 Cards): Hydrocode models, planetary watch│
├─────────────────────────────────────────────────────────────────────────────┤
│ 3. SCIENTIFIC PHENOMENA (e.g., Kola Superdeep Borehole, Hypatia's Astrolabe)│
│    • Card 0 (Hook): The extreme metric or barrier that defied expectations │
│    • Genesis & Objective (1–2 Cards): Project Mohole rivalry, Mohorovičić target│
│    • Engineering Apparatus (2 Cards): Uralmash-15000 rig, mud turbine drills│
│    • Deep Physical Anomalies (2 Cards): 12,000m wall, plastic rock at 180°C │
│    • Seismic Revelations (1–2 Cards): Disproved basalt layer, hot water & gas│
│    • Seal & Modern Legacy (1 Card): Bolted metal cap & continental crust science│
├─────────────────────────────────────────────────────────────────────────────┤
│ 4. CULTURAL LORE & ANCIENT ARTIFACTS (e.g., Antikythera, Voynich Manuscript)│
│    • Card 0 (Hook): The impossibility of the object & why it stuns observers│
│    • Discovery Provenance (1–2 Cards): Shipwreck dive, Villa Mondragone sale │
│    • Physical Anatomy & Craftsmanship (2–3 Cards): Gears, parchment, ink    │
│    • Decryption & Analysis (2 Cards): 3D X-ray tomography, statistical Zipf │
│    • Unsolved Enigmas (1–2 Cards): Missing zodiac markers, unidentified flora│
│    • Historical Paradigm Shift (1–2 Cards): Rewriting ancient Hellenistic science│
└─────────────────────────────────────────────────────────────────────────────┘
```

---

### Concrete Expanded Seed Topics

#### 1. Ada Lovelace & The Analytical Engine (Expanded 8-Card Narrative)
- **Card 0 (Hook Card)**: Countess of Lovelace, pioneering mathematician who recognized that Charles Babbage's mechanical computer could process symbolic logic beyond pure numbers, conceiving the modern computer program.
- **Card 1 (Genesis — Lineage)**: Born in 1815, Ada was the sole legitimate child of Romantic poet Lord Byron and reformist mathematician Annabella Milbanke, whose bitter separation left Ada with no memory of her father.
- **Card 2 (Genesis — Formative Training)**: Fearing Ada would inherit her father's mercurial temperament, her mother enforced a rigorous daily regimen of geometry, astronomy, and symbolic logic from age four.
- **Card 3 (Genesis — Childhood Resilience)**: Paralyzed by a bout of measles at age thirteen and confined to bed for nearly three years, Lovelace assiduously studied mathematics and designed a mechanical flying machine.
- **Card 4 (Crucible — Meeting Babbage)**: In June 1833, at seventeen, mentor Mary Somerville introduced Ada to Charles Babbage; transfixed by his prototype Difference Engine, Ada began a decadelong collaboration.
- **Card 5 (Breakthrough — The Menabrea Translation)**: In 1842, while translating an Italian treatise on Babbage's planned Analytical Engine, Lovelace expanded the work with seven extensive appendices labeled Note A through G.
- **Card 6 (Anatomy — Note G & The First Algorithm)**: In Note G, Lovelace drafted an intricate tabular trace showing the engine calculating Bernoulli numbers step-by-step—widely verified as the first published computer algorithm.
- **Card 7 (Vision & Legacy — "Poetical Science")**: Lovelace foresaw that machines could manipulate music, graphics, and scientific symbols a century before digital computing; in 1980, the US Department of Defense named the high-integrity language *Ada* in her honor.

#### 2. The Antikythera Mechanism (Expanded 7-Card Narrative)
- **Card 0 (Hook Card)**: An ancient analog computer composed of thirty interlocking bronze gears discovered in a shipwreck, capable of calculating planetary cycles with mathematical precision over 1,400 years before European clockwork.
- **Card 1 (Genesis — The 1900 Discovery)**: Sponge divers sheltering from a storm near the Greek island of Antikythera discovered a Roman galley wrecked in the 1st century BCE, retrieving bronze statues and an unnoticed corroded lump.
- **Card 2 (Genesis — The Embedded Cogwheel)**: In May 1902, Greek archaeologist Valerios Stais examined the disintegrating rock fragment and noticed a precision bronze gear with legible Greek inscriptions embedded in its core.
- **Card 3 (Anatomy — Differential Epicyclic Gearing)**: Hidden within the casing was a revolutionary pin-and-slot epicyclic gear train that mechanically varied the speed of the Moon's display, modeling the elliptical lunar orbit identified mathematically centuries later by Kepler.
- **Card 4 (Anatomy — Astronomical & Olympic Calendars)**: Dials on the rear casing tracked the 235-month Metonic cycle, the 76-year Callippic cycle, the 223-month Saros eclipse cycle, and the 4-year pan-Hellenic athletic games including the ancient Olympics.
- **Card 5 (Deep Evidence — Micro-Focus X-Ray Tomography)**: In 2005, an international research team used an eight-ton 3D X-ray tomograph to reconstruct all internal gears and read 3,500 characters of crushed explanatory Greek text.
- **Card 6 (Legacy — Paradigm Shift)**: The mechanism proved that classical Hellenistic engineers possessed gear manufacturing techniques and planetary mathematical models once believed completely impossible for the ancient world.

#### 3. The 1908 Tunguska Event (Expanded 7-Card Narrative)
- **Card 0 (Hook Card)**: A 12-megaton extraterrestrial airburst that leveled 80 million trees across 2,150 square kilometers of Siberian taiga in 1908, generating atomic-scale devastation without leaving a single impact crater.
- **Card 1 (Genesis — Atmospheric Shockwaves)**: On the morning of June 30, 1908, seismographs in Irkutsk, Tashkent, and London recorded tremors, atmospheric barometers in England registered pressure fluctuations, and bright midnight glows lit European skies.
- **Card 2 (The Incident — Eyewitness Reports)**: Nomadic Evenki hunters and station agents along the Trans-Siberian Railway 60 kilometers away witnessed the sky split in half, followed by a thermal blast so intense it scorched their clothes.
- **Card 3 (The Investigation — Kulik's 1927 Trek)**: Delayed nineteen years by political upheaval and World War I, mineralogist Leonid Kulik mounted the first Soviet expedition, expecting a giant iron meteorite crater like Arizona's.
- **Card 4 (Anatomy — The Telegraph-Pole Forest)**: Instead of a crater, Kulik discovered ground zero surrounded by standing, branchless "telegraph-pole" trees stripped clean by a direct vertical downward shockwave.
- **Card 5 (Deep Evidence — The Airburst Physics)**: Decades of core sampling confirmed no iron mass existed; supercomputer hydrocode simulations revealed a 50–60 meter stony asteroid exploded 5 to 10 kilometers aloft due to atmospheric ram pressure.
- **Card 6 (Legacy — The Birth of Planetary Defense)**: Tunguska established the modern science of asteroid atmospheric entry and remains the reference event driving NASA and ESA planetary defense observation networks today.

#### 4. The Kola Superdeep Borehole (Expanded 7-Card Narrative)
- **Card 0 (Hook Card)**: A 12,262-meter (40,230 ft) vertical needle drilled into the Baltic continental crust—the deepest man-made hole on Earth, which shattered fundamental geological models of the crust.
- **Card 1 (Genesis — Subterranean Space Race)**: In May 1970, Soviet scientists launched the SG-3 project on the remote Kola Peninsula to rival the American Project Mohole and drill through the continental crust to the mantle boundary.
- **Card 2 (Engineering — The Uralmash-15000 Rig)**: Engineers constructed a 20-story enclosed drilling tower and developed mud-turbine drills where only the diamond bit rotated at the base, suspended from 12 kilometers of high-tensile alloy pipes.
- **Card 3 (The 12-Kilometer Threshold)**: In 1989, the drill bit reached 12,262 meters; unexpectedly, temperatures soared to 180°C (356°F)—nearly double geologists' predictions—causing the deep rock to behave like soft plastic.
- **Card 4 (Deep Evidence — Disproving the Basalt Boundary)**: Geologists had expected seismic waves at 7 km to mark a transition from granite to dense basalt; drill cores revealed only continuous fractured granite permeated with superheated mineral water and hydrogen gas.
- **Card 5 (Deep Evidence — Two-Billion-Year-Old Microfossils)**: Microscopic fossilized single-cell marine plankton were recovered from core samples extracted 6.7 kilometers beneath the surface, intact despite intense geological pressures.
- **Card 6 (Legacy — The Welded Cap)**: After multiple drill bits melted and boreholes collapsed in the superheated rock, drilling halted in 1992; today, the site lies abandoned, sealed only by a heavy bolted metal cap.

*(Similar expanded narrative structures will be applied to Mansa Musa, Hypatia, Ibn Battuta, Voynich Manuscript, and the Roman Empire Auction).*

---

### Automated Wikipedia Harvesting Pipeline Realignment

For dynamic and live discovery topics, `server/contentPool.ts` and `src/services/wikipediaService.ts` currently extract sentences semi-randomly from whichever section matched first, then stitch introductory summary sentences to the end.

The upgraded **Intelligent Narrative Segmenter** will operate without arbitrary length restrictions:
1. **Section Hierarchy Extraction**: Rather than parsing a single arbitrary section, the harvester inspects the article's table of contents and parses sections by their natural chronology:
   - **Hook**: Lead overview extract for Card 0.
   - **Genesis**: Sections titled "Early life", "Background", "Origins", "Discovery", "Precedents".
   - **Crucible & Breakthrough**: Sections titled "Career", "Invention", "Expedition", "Journey", "Construction", "Development".
   - **Anatomy & Deep Evidence**: Sections titled "Characteristics", "Analysis", "Mechanism", "Structure", "Observations".
   - **Conflict & Climax**: Sections titled "Controversy", "Assassination", "Eruption", "Trial", "Dispute", "Crisis".
   - **Legacy & Resonance**: Sections titled "Later life", "Aftermath", "Impact", "Legacy", "Modern research", "Significance".
2. **Dynamic Card Count**: If an article has rich content across 4 or 5 sections, the harvester generates 8–12 cohesive cards. If an article is shorter, it forms 5–7 cards. No artificial truncation.
3. **Anaphora Resolution**: Sentences beginning with detached pronouns or pronouns without immediate context (e.g. "He later married...", "King was a Baron...") are cleanly expanded to refer to the topic's subject.
4. **Media Cadence Matching**: Assigns distinct archival gallery images across cards, applying the 75/25 visual/text pacing rhythm regardless of whether a topic has 5, 8, or 12 cards.

---

## 4. Technical Architecture & Data Strategy

### System Component Diagram

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                           SMARTSCROLL CLIENT                                │
├─────────────────────────────────────────────────────────────────────────────┤
│  App.tsx                                                                    │
│   ├── FeedContainer                                                         │
│   │    └── TopicRow (Pinned Header + Pinned Footer)                         │
│   │         ├── Fixed Header (Topic Title + Wikipedia Link)                 │
│   │         ├── Content Carousel (Horizontal Scroll Snap, N cards)          │
│   │         │    ├── [Card 0] NarrativeHookCard (Thesis & Lead Media)       │
│   │         │    │       (No category tags, full editorial immersion)       │
│   │         │    ├── [Card 1] StatementTwistCard (Genesis Stage)            │
│   │         │    ├── [Card 2] StatementTwistCard (Genesis Stage - Detail)   │
│   │         │    ├── [Card 3] StatementTwistCard (Crucible Stage)           │
│   │         │    ├── [Card 4] StatementTwistCard (Crucible Stage - Climax)  │
│   │         │    ├── [Card 5] StatementTwistCard (Anatomy/Evidence Stage)   │
│   │         │    ├── [Card 6] StatementTwistCard (Conflict Stage)           │
│   │         │    └── [Card 7+] StatementTwistCard (Legacy Stage)            │
│   │         └── TopicCardFooter (Consistent Pinned Navigation Buttons)      │
└──────────────────────────────────────┬──────────────────────────────────────┘
                                       │
                                       ▼ API / Feed Layer
┌─────────────────────────────────────────────────────────────────────────────┐
│                           SERVER & CONTENT POOL                             │
├─────────────────────────────────────────────────────────────────────────────┤
│  seedTopics.ts: Ground-truth curated topics with multi-card narrative arcs  │
│  contentPool.ts: Section-hierarchy segmenter with dynamic card count        │
│  wikipediaService.ts: Client-side discovery parser with chronologic order   │
│  textCleaner.ts: Anaphora resolution & pronoun antecedent cleaner           │
└─────────────────────────────────────────────────────────────────────────────┘
```

### Data Model Updates
In `types.ts`, `FeedCard` and `SmartScrollFact` will support optional narrative stage sequencing metadata:
```ts
export type NarrativeStage = 'hook' | 'genesis' | 'crucible' | 'anatomy' | 'conflict' | 'legacy';

export interface FeedCard {
  id: string;
  topicId: string;
  topicSlug: string;
  cardType: 'narrative' | 'statement';
  extractText: string;
  // Optional narrative sequencing metadata (used for chronological sorting; never displayed as tags)
  narrativeStage?: NarrativeStage;
  stageOrder?: number;
}
```

### Verification & Testing Strategy
1. **Multi-Card Flow Audit**: Verify that Ada Lovelace expands to her full 8-card story (Childhood -> Mentors -> Babbage -> Menabrea -> Note G -> Vision -> Turing/Legacy) with zero backwards chronological leaps.
2. **Uncapped Length Verification**: Verify topics with varying lengths (e.g. 7, 8, or 10 cards) scroll smoothly through horizontal snap points without clipping or navigation layout breaks.
3. **Zero-Tag Verification**: Inspect all rendered cards to ensure no category pill boxes or stage tags clutter the UI.
4. **Compilation & Lint Verification**: Co-execute `compile_applet` and `lint_applet` together before completion to guarantee 0 TypeScript errors and seamless server execution.
