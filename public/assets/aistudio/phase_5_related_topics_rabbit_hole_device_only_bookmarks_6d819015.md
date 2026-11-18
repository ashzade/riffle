# Phase 5: Related Topics Rabbit Hole & Device-Only Bookmarks

## Objective
Complete the V1 reader exploration and return-reader loop by expanding end-of-deck **Related Topics to 3–5 connected stories** with a persistent **"Back to feed"** navigation control, and wiring an optimistic **Save** toggle on every topic card paired with a lightweight **"Saved on this device"** drawer (with honest device-only memory disclosure and zero post-V1 collection/search bloat).

---

## Global Guardrails for This Phase
- **No Accounts or Login Walls**: Bookmarks remain strictly anonymous and device-scoped (`localStorage` + device-keyed `/api/bookmarks`). Clearly label the UI: *"Saved on this device only — no account required."*
- **Stay Within V1 Scope**: Do **not** build folders, tags/collections management, full-text search, or export tools inside the Saved drawer. Keep it fast, clean, and minimal.
- **Touch & Chrome Discipline**: All interactive buttons (`Save`, `Related topic` items, `Back to feed`, drawer close) must meet `>= 44x44px` touch target sizing on mobile.

---

## Implementation Tasks

### 1. Expand Related Topics (`3–5` Links) & "Back to Feed" Trail Navigation
- **End-of-Deck Card**:
  - Render **3–5 connected Related Topics** (resolved from `topic.relatedTopicIds` with automatic fallback to same-category/tag archive matches so every deck shows 3–5 valid, non-retired topics).
  - Display each related link as a clean editorial row with category + title (`>= 44px` tap height).
- **Trail Stack & "Back to feed" Control**:
  - Maintain an in-memory `trailReturnStack` in the feed state.
  - When a reader taps a Related Topic:
    1. Record `related_topic_clicked` telemetry.
    2. Push the current feed `topicIndex` onto `trailReturnStack`.
    3. Fetch/insert the target topic immediately below the current row (or jump to it if already loaded in the feed) and smoothly snap-scroll straight to Slide 0 of the chosen topic.
  - While `trailReturnStack` is non-empty, display a clean, unobtrusive **"← Back to feed"** pill button in the top header chrome (`>= 44px` tap target).
  - Tapping **"← Back to feed"** pops the stack and smoothly scrolls the reader back to their exact previous vertical feed position.

### 2. Wire Optimistic "Save" Toggle on Topic Cards
- Add/wire the **Save (`Bookmark`)** button in the topic action controls (alongside Thumbs-Up/Down and Share):
  - **Optimistic UI (`<= 100ms`)**: Toggling Save immediately updates icon fill (`#1F7A4D` Riffle Green when saved) and syncs to both `localStorage` and `POST/DELETE /api/bookmarks` keyed by anonymous `deviceId`.
  - **First-Save Disclosure**: On the user's first save on that device, display a subtle, non-blocking inline toast/caption: *"Saved on this device only — no account required."*
  - **Telemetry**: Emit `topic_saved` (`deeper_action`) when saved.

### 3. Lightweight "Saved on This Device" Drawer
- Add a quiet **Saved** icon/button (with saved count badge when `> 0`) in the top header bar.
- Tapping opens a clean slide-over drawer (desktop) / bottom sheet (mobile):
  - **Header**: `"Saved topics"` + clear subtitle: *"Saved on this device only. Clearing browser data removes saved stories."*
  - **List**: Chronological list of saved topics showing title, category, and a subtle remove (`Saved`) toggle.
  - **Tap Action**: Tapping any saved topic closes the drawer and jumps smoothly into that topic in the reader (with **"← Back to feed"** available to return).
  - **Empty State**: Concise editorial message encouraging the reader to tap **Save** on any story they want to revisit.

---

## Verification & Exit Criteria
- [ ] Every End-of-Deck card renders `3–5` valid, clickable Related Topics.
- [ ] Tapping a Related Topic scrolls directly into that topic and surfaces **"← Back to feed"**, which returns accurately to the originating feed row.
- [ ] Tapping **Save** toggles state instantaneously, persists across page reloads, displays the one-time *"Saved on this device only"* notice, and populates the **Saved** drawer.
- [ ] Typecheck and build pass.