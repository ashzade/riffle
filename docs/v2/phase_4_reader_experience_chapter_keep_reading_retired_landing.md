# Phase 4: Reader Experience, Chapter Keep Reading & Retired Landing

## Objective
Update the React frontend to deliver Riffle's distraction-free V1 reading experience: restrict the Row 0 Intro screen to **first-time visitors only**, remove inline tutorial tip nags, display **topic title + deck position + dispute labels** on every slide while keeping existing `Wiki ↗` links intact, wire multi-chapter **Keep reading** pagination through the end of the source article, track accurate active dwell time, and render a graceful landing card for retired shared URLs.

---

## Global Guardrails for This Phase
- **Preserve `Wiki ↗` Links in Current UI Position**: Keep the existing top-right `Wiki ↗` / `sourceLabel ↗` buttons on Narrative Hook, Fact, and Summary cards in their exact current layout position and styling. Do not fire ranking-boost signals on click.
- **No Unrelated Fallback Images**: If `card.mediaType === 'none'` or an image fails to load (`onError`), immediately render the clean editorial **Text Card** layout—never an empty container or stock fallback.
- **Editorial Polish & Mobile Chrome**: Keep fixed top/bottom chrome `< 15%` viewport height on mobile (`<768px`), keep all touch targets `>= 44x44px`, and render static metadata (category, dispute label, deck counter) as clean unboxed typography with middot (`·`) separators rather than stacked static pills.

---

## Implementation Tasks

### 1. First-Visit-Only Onboarding & Removal of Contextual Tip Nags
- Update client visit-state management (`localStorage`):
  - Store `introSeenAt` (ISO timestamp or `null`) and `lastVisitAt` (previous session timestamp).
  - Show the Row 0 Intro card **only** when `introSeenAt === null` (and not landing directly on a shared `?t=` link). Once dismissed or scrolled past, set `introSeenAt` permanently—**remove** the 14-day return timer that re-showed onboarding.
  - On every session start, pass the previous `lastVisitAt` as `since` to `/api/feed`, then update `lastVisitAt` for future visits.
- **Remove Contextual Tip Nags**: Delete inline `"Swipe left to go deeper"` / `"Tap thumbs up"` tip banners and tip-counter state so reading starts with zero UI clutter.

### 2. Retired Shared Link (`/?t=<id>`) Landing Card
- When the app boots with `?t=<topicId>` and the server reports `status === 'retired'` (or unknown):
  - Render a calm, editorial full-viewport landing card at the top of the feed explaining: *"This story has been archived from the live feed"* with a single high-contrast primary CTA (**"Explore Today's topic"**) that smoothly scrolls into Today's Topic and the live feed.

### 3. Topic Header, Metadata Discipline & Active Dwell Telemetry
- **Slide Header & Metadata**:
  - On Slide 0 (Hook), display a subtle `"Today's topic"` kicker when `topic.isTodaysTopic` is true (or `"New"` when `topic.isNewSinceLastVisit` is true).
  - On **all slides** (Hook, Fact, and Summary), clearly display the **topic title**, **deck position** (`1 / 7` or `Topic Title · 3 of 7` with `tabular-nums`), and any **`disputeLabel`** (`Legend`, `Disputed`, `Myth`) as clean unboxed editorial typography while preserving the existing `Wiki ↗` button on the right.
- **Precision Dwell & Funnel Tracking**:
  - Track active visible dwell time per slide (`visibilitychange` + horizontal slide index + vertical topic index):
    - Emit `hook_viewed_3s` once Slide 0 stays visible for `>= 3000ms`.
    - Emit `dwellMs` per slide transition to `/api/telemetry`.
    - Report any broken media `onError` events so broken-image share can be monitored.

### 4. Multi-Chapter "Keep Reading" Engine
- Remove any fixed 10–11 card ceiling on deck length.
- Add an unobtrusive **"Keep reading"** trigger on Fact cards (when `hasMoreChapters` is true) and a clear primary **"Keep reading — Next chapter"** button on the End-of-Deck Summary card:
  - Clicking fetches `GET /api/topics/:id/chapters?afterIndex=...`.
  - Show a subtle inline loading state inside the button (`<= 100ms` visual response).
  - Insert the newly fetched chapter slides immediately before the End-of-Deck Summary card, update the deck total (`3 of 10`), and smoothly advance the horizontal carousel to the first newly loaded chapter.
  - Repeat sequentially until `hasMore === false`, at which point the End-of-Deck card cleanly indicates the full article has been covered.

---

## Verification & Exit Criteria
- [ ] First-time visitor sees Row 0 Intro once; reloading or simulating a 14+ day gap never re-shows Row 0 Intro, and zero inline swipe/thumbs tip banners appear.
- [ ] Navigating to `/?t=nonexistent-id` displays the friendly archived-topic landing card and scrolls smoothly into Today's Topic.
- [ ] Clicking **Keep reading** on a multi-chapter topic dynamically appends new chapter slides ahead of the summary card and advances to the new chapter without losing scroll position.
- [ ] `Wiki ↗` links remain visible and functional in their original card header positions.
- [ ] Typecheck and build pass.