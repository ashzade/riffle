# Riffle V1 Vision Alignment Plan

Aligns Riffle's product experience, content pipeline, feed ranking, and analytics with the V1 Product Requirements while honoring your confirmed UX and scope choices.

## User Review & Critical Decisions

> [!IMPORTANT]
> The decisions below reflect your confirmed choices and govern this plan. The only planned schema addition (`contentNote` on topics) is additive and nullable, so existing archived topics remain intact.

- **Confirmed — Full V1 Scope**: Address product UX, feed ordering, content eligibility/safety, archive scale, and V1 health/funnel metrics together.
- **Confirmed — Keep IntroCard for First-Time Visitors**: Preserve the Row 0 `IntroCard` on a device's first visit (remembered once dismissed, skipped on repeat visits and shared links).
- **Confirmed — Sensitive Subjects with Content Note**: Replace the strict hard-ban on violence, atrocity, and death with a content-note tier plus strict suppression of graphic imagery.
- **Confirmed — Keep Current Source Attribution Links**: Retain the existing header and card source links as currently implemented, keeping outbound source clicks at zero ranking and success weight.
- **Confirmed — "Dive Deeper" on Key Takeaways Card Only**: Rename the chapter-continuation action to **"Dive deeper"** and surface it exclusively on the key takeaways card at the end of a topic (not on mid-deck fact slides).
- **Confirmed — Keep Media Credit & Revision Provenance As-Is**: Leave existing media credit placement and article revision handling unchanged in the current app.

---

## 1. Overview & Core Concept

- **What It Does**: Bridges the remaining gaps between the current build and the V1 vision so Riffle operates as a self-contained, swipeable long-form knowledge destination—eliminating dead-end single cards, surfacing new arrivals first for returning devices, explaining personalized picks, safely supporting sensitive historical topics with a content note, and tracking the full V1 topic funnel and return metrics anonymously.
- **Target Audience / Persona**:
  - *Curious Browsers* arriving from shared links or discovery who judge the app within seconds on the first hook card and image.
  - *Return Readers* revisiting on the same device who expect fresh topics added since their last visit, clear "why you're seeing this" signals, and reliable device-local saves.
- **Key Value**: Delivers depth without friction—every topic opens with a crisp narrative hook (~45 words or fewer), offers a clear **"Dive deeper"** continuation at the end-of-topic key takeaways card, and measures genuine reading depth rather than outbound exits.

### Gap Summary (Vision vs. Current Build)

| V1 Requirement | Current State | Planned Alignment |
| :--- | :--- | :--- |
| **Sensitive subjects** (§6.3) | Hard-rejects all violence/atrocity/death topics | Allow factual sensitive topics with an explicit `contentNote` notice and zero graphic imagery |
| **Returning visitors** (§5.1.1) | New arrivals capped at 2 mid-feed slots after Anchor/Skipped | Serve all unseen topics added since `lastVisitAt` first, then the regular ranked feed |
| **Why you're seeing this** (§5.1 P1) | Suppressed in V1 `matched` pool mode | Surface concise `"Because you explored …"` / `"Related to …"` labels on interest-matched cards |
| **Chapter continuation & single-card items** (§5.3, App.) | Labeled "Keep reading" (also wired onto the final fact slide); unexpanded verbatim cards are dead ends | Keep continuation solely on the key takeaways card labeled **"Dive deeper"**; eliminate dead-end single cards |
| **Image safety & relevance** (§6.5) | Logos/flags/icons penalized in score; no explicit gore/nudity/graphic block | Hard-exclude graphic/nudity/gore imagery and non-subject logos/flags/icons |
| **Hook length & 1,000-topic scale** (§5.2, §6.2) | Hook bounded on render, not always enforced at ingest/backfill | Enforce ≤45-word complete-sentence hook cap at ingestion and add archive scale/health reporting |
| **V1 health metrics** (§7) | Missing TTFC, first-topic deck-open rate, topics/session, sessions/week | Add anonymous TTFC, first-visit deck-open %, session depth, and weekly return cadence metrics |

---

## 2. User Experience & User Flows

### Key User Flows

1. **First-Time Arrival & Deck Discovery**:
   - First-time visitors encounter `IntroCard` as Row 0; repeat visitors and `?t=` shared-link visitors land directly on the active topic hook.
   - Slide 0 presents the topic title, a concise ≤45-word narrative hook, existing media and attribution UI, and—when applicable—a `contentNote` notice and/or `Disputed` / `Legend` / `Myth` marker.
2. **Reading & "Dive Deeper" at End of Topic**:
   - Readers swipe horizontally through the hook and fact slides without mid-deck chapter clutter.
   - On the **key takeaways card** at the end of a topic, when additional article chapters are available, a **"Dive deeper"** action lets the reader expand the next chapter inline.
   - Single-card items that could not auto-expand into chapters still resolve into the key takeaways exit with **Related stories** (3–5 connected topics) and **Next Topic**, guaranteeing zero dead-end decks.
3. **Returning Reader Feed & Interest Transparency**:
   - When a returning device opens the app, unseen topics published after `lastVisitAt` appear at the top of the feed (immediately following Today's Topic or a pinned `?t=` shared topic) with a `"New since your last visit"` label.
   - Topics chosen due to device category affinity or related-topic overlap display a `"Because you explored …"` / `"Related to …"` indicator.
4. **Sensitive Topics**:
   - Topics flagged with a `contentNote` show a clear content advisory (e.g., `"Content note: Historical violence or loss of life"`), paired only with non-graphic imagery (or text-only cards if no safe image passes safety filters).

---

## 3. Key Product Decisions & Trade-Offs

- **Decision 1 — Two-Tier Content Safety Instead of Blanket Rejection**
  - *Chosen Approach*: Split eligibility into a hard-ban list (contemporary exploits/glorification, living-person biographies, graphic gore/nudity) and a sensitive-historical tier that sets a structured `contentNote` and enforces strict non-graphic media filtering (falling back to text-only cards when no safe image exists).
  - *Why*: Matches §6.3 ("topics involving violence, atrocity or death may be included only with a content note and no graphic imagery") while protecting readers from shocking visuals.
  - *Alternatives Considered*: Keeping the blanket ban (fails the vision doc) or adding blurred click-to-reveal images (adds friction and risks exposing graphic content).

- **Decision 2 — "New Since Last Visit" Priority Queue**
  - *Chosen Approach*: Partition unseen eligible topics published after `lastVisitAt` ahead of the standard 5-pool blend for returning visitors, still respecting variety rules (never 3 consecutive same subject or media type) and excluding downvoted/seen topics.
  - *Why*: Directly implements §5.1.1 ("Returning readers see topics added since their last visit first, then the regular feed") instead of burying new arrivals in a 2-slot mid-batch cap.
  - *Alternatives Considered*: Leaving the 2-slot cap (causes returning readers to wait deep into a session to see fresh stories).

- **Decision 3 — End-of-Topic "Dive Deeper" & Zero Dead-End Single Cards**
  - *Chosen Approach*: Restrict chapter continuation to the key takeaways card at the end of each topic, labeled **"Dive deeper"**, and ensure any unexpanded verbatim item still includes a key takeaways exit with Related stories and Next Topic.
  - *Why*: Keeps horizontal fact slides focused and uncluttered while ensuring single-card items always lead somewhere.
  - *Alternatives Considered*: Showing chapter buttons on mid-deck fact slides (rejected to keep reading flow clean).

- **Decision 4 — Preserve Existing Media Credit & Revision Provenance**
  - *Chosen Approach*: Leave media credit presentation and source revision tracking untouched in the current app.
  - *Why*: Aligns with your preference to keep the existing attribution and provenance behavior as-is.
  - *Alternatives Considered*: Adding schema revision columns and always-on media caption overlays (dropped per feedback).

---

## 4. Technical Architecture & Data Strategy *(Technical Reference)*

### System Architecture & Flow

```
┌───────────────────────────────────────────────────────────────────────────┐
│                          INGESTION & CURATION                             │
│  Wikipedia / Pre-Narrated / Sourcing                                      │
│   ├─ Enforce ≤45-word complete-sentence Hook + 5–8 narrative fact cards   │
│   ├─ Two-tier Eligibility: living-person ban; violence -> contentNote     │
│   └─ Strict Media Safety: block graphic/gore/nudity + non-subject icons   │
└───────────────────────────────────┬───────────────────────────────────────┘
                                    ▼
┌───────────────────────────────────────────────────────────────────────────┐
│                       PERMANENT ARCHIVE (PostgreSQL + Index)              │
│   topics (content_note, ...)                                              │
│   topic_cards (hook, facts, summary) │ topic_chapters │ daily_features    │
└───────────────────────────────────┬───────────────────────────────────────┘
                                    ▼
┌───────────────────────────────────────────────────────────────────────────┐
│                         FEED & TELEMETRY ENGINE                           │
│   ├─ Shared ?t= Slot 0 / Today's Topic Slot 0–1                           │
│   ├─ Returning visitor: unseen topics > lastVisitAt FIRST                 │
│   ├─ Regular feed: quality + dwell + device affinity + variety guard      │
│   ├─ Labels: "New since your last visit", "Because you explored …"        │
│   └─ Privacy-only anonymous device metrics (TTFC, deck-open %, depth)     │
└───────────────────────────────────┬───────────────────────────────────────┘
                                    ▼
┌───────────────────────────────────────────────────────────────────────────┐
│                           CLIENT READER EXPERIENCE                        │
│   IntroCard (1st visit) -> TopicRow (Hook + Facts + Key Takeaways)        │
│   ├─ ContentNote notice when flagged (non-graphic media only)             │
│   ├─ "Dive deeper" solely on Key Takeaways card when chapters remain      │
│   └─ Related stories (3–5) + "Back to feed" trail + Device-only Saved     │
└───────────────────────────────────────────────────────────────────────────┘
```

### Data Model & State Additions

- **Topic Record Extension** (PostgreSQL + in-memory archive + JSON snapshot):
  - `contentNote` (nullable text): Present when a topic covers sensitive historical violence, atrocity, or death; triggers editorial advisory rendering and graphic-media suppression.
- **Feed & Card Payload Extensions**:
  - Stamp `contentNote` onto served topic metadata.
  - Ensure `feedReason` is populated for `matched` personalized picks when personal relevance exceeds threshold (`"Because you explored …"` / `"Related to …"`).
- **Analytics Rollup Extensions**:
  - Track anonymous `timeToFirstCardMs` histograms, `firstTimeVisitorDeckOpenRate` (first-time devices opening a deck on their first topic vs. target ≥40%), `topicsPerSession` average/median, and `sessionsPerWeek` across returning devices.

### Interactive Component & State Mapping

- **Eligibility & Media Safety Pipeline**:
  - `evaluateTopicEligibility` returns `{ ok, reasons, contentNote }`—separating hard rejections (`living_person_*`, `insufficient_depth`) from sensitive-topic flags (`sensitive_violence_death` -> sets `contentNote`).
  - Media quality/safety filters hard-reject candidates matching nudity, gore, graphic medical imagery, or non-subject emblems/flags/logos/icons; topics with `contentNote` also apply stricter photographic filtering and fall back cleanly to text-only cards when uncertain.
- **Ingestion & Hook Validation**:
  - Ingestion paths trim/validate Slide 0 hook copy to ≤45 words in complete sentences at ingest time, and ensure verbatim items either expand into 5+ card decks or attach a key takeaways exit with related topics and chapters.
- **Feed Ordering & Variety**:
  - When `lastVisitAt` is supplied and unseen topics have `publishedAt > lastVisitAt`, rank those new-since-last-visit topics ahead of the regular pool (after any pinned `?t=` or Today's Topic card) while still running `enforceVarietyRules` (no 3 consecutive same category or visual type).
- **Deck UI (Hook, Fact, & Key Takeaways Cards)**:
  - Render a `Content note` notice on Slide 0 and the key takeaways card when `topic.contentNote` is set.
  - Keep existing media credit and source attribution UI unchanged.
  - Render the chapter-continuation action exclusively on the key takeaways card at the end of a topic, labeled **"Dive deeper"** (removing any mid-deck fact-slide chapter trigger), and ensure unexpanded single-card items still display Key Takeaways / Related Stories navigation.
- **Telemetry & Funnel Tracking**:
  - Measure client TTFC from boot to first topic render and emit on first topic impression; compute first-time visitor first-topic deck-open conversion, topics per session, and weekly sessions per returning device in the analytics dashboard endpoint.

### Verification Plan

- Run existing and newly added unit/integration tests covering:
  - Sensitive topic classification (`contentNote` vs. living-person hard reject) and graphic/icon media hard-filtering.
  - Returning-visitor `lastVisitAt` first-in-feed ordering and `matched` pool `"Because you explored …"` reason generation.
  - Hook ≤45-word complete-sentence enforcement and zero dead-end single-card deck assembly.
  - V1 analytics calculations (TTFC, first-time deck-open rate, topics/session, sessions/week).
- Verify production TypeScript build, lint checks, and live browser inspection of mobile + desktop layouts (IntroCard first visit, sensitive content note display, **"Dive deeper"** exclusively on the key takeaways card, and `"Because you explored …"` labels).
