# Product Requirements Document: Media Reporting & Global Suppression
**Product:** Riffle (SmartScroll)  
**Feature:** One-Tap Media Reporting & Permanent Suppression   
**Date:** November 13, 2026  

---

## 1. Overview & Problem Statement
Riffle (SmartScroll) surfaces curated and open-data media across various topics. Occasionally, surfaced media assets are irrelevant, broken, or inappropriate. Users currently have no way to dismiss or report bad assets.

This feature adds a single-tap **"Report"** button directly inside the existing **Media Info Overlay** (`Licensing Details` card). Tapping **Report** immediately hides the media for this reader, permanently suppresses that specific media asset across **all topics for every reader** (it is stripped from the shared pool, not merely hidden on one device — see §2 and §5.1), and appends an entry to a server-side `.log` file for admin review.

---

## 2. Goals & Non-Goals

### Goals
* **One-Tap Action:** Reporting and suppressing a media asset takes a single click/tap—no reason selection, confirmation dialogs, or undo flows.
* **Immediate & Global Suppression:** Reported media disappears from the reporting reader's view immediately, and is permanently suppressed across **all topics** for **every reader** — the asset is stripped from the shared pool, not merely hidden on one device. §5.1 covers both layers.
* **Simple Admin Logging:** Append every report to a plain-text `.log` file accessible directly on the server/host filesystem for easy inspection or batch cleanup.

### Non-Goals
* User authentication, accounts, or cross-device syncing.
* Collecting report categories/reasons (`Irrelevant` vs. `Inappropriate`) or free-text feedback.
* Accidental-tap prevention, confirmation modals, or undo toasts.
* Admin UI dashboards (a standard `.log` file is sufficient).

---

## 3. User Stories
* **As a user**, when I see media that doesn't belong or shouldn't be there, I want to tap **Report** once in the info overlay so it vanishes immediately and never shows up again on this topic or any other.
* **As the builder/admin**, I want every reported media item logged to a `.log` file on the backend so I can inspect reported assets and purge them from my datasets if needed.

---

## 4. UX / UI Design Specifications

### 4.1 Entry Point: Media Info Overlay
Inside the existing dark translucent info card (`LICENSING DETAILS`, license badge, description, and `DETAILS v`):
* **Placement:** Add a **`REPORT`** button in the bottom-right footer of the info overlay, aligned horizontally across from `DETAILS v`.
* **Visual Styling:** Match the existing dark green/charcoal aesthetic (`#1E2B22`). Style `REPORT` in uppercase monospace/sans-serif matching `DETAILS`, using a muted text color at rest and a subtle red/coral hover state.
* **What the control says:** the visible label stays the single word `REPORT` (§2 rules out reason codes), and the description the reader acts on states the real consequence — the asset is hidden **for every reader** while a replacement is looked for. It must not describe a device-local hide, must not promise a different consequence than the other entry point below, and must not name a reason (`broken`, `irrelevant`) the reader never chose. Both report affordances render the same two strings, exported as `reportDisclosure` / `reportConfirmation` from `src/components/media/RiffleMediaViewer.tsx` and pinned by `tests/mediaReportContract.test.ts`.
* **Second entry point:** the "Media Unavailable" panel exposes the same action and therefore carries the identical label, description, and accessible name.

### 4.2 Interaction Flow (Single-Tap)
1. User opens the info overlay and clicks/taps **`REPORT`**.
2. **Immediate Execution (No intermediate steps):**
   * The info overlay closes.
   * The reported media card is immediately removed from the active view / skipped to the next item in the feed.
   * The asset ID is saved to the user's local suppression list.
   * A fire-and-forget request logs the report to the backend `.log` file.
   * Both entry points then show `Reported` with the same disclosure text as before the tap: the reader is told what happened, not asked to confirm it.

---

## 5. Functional Requirements

### 5.1 Client-Side Persistence & Global Suppression (No Auth)
* **Storage:** Store suppressed media identifiers in `localStorage` (e.g., `riffle_suppressed_media` as a JSON array or Set of canonical `media_id`s / source URLs).
* **Global layer:** the same tap posts `/api/report`, which writes the canonical keys to the permanent reported-media store (server-side `reportedMediaStore`, mirrored to Firestore `reported_media`) and strips them from the live pool, so the asset is not served to any reader. `tests/mediaReporting.test.ts` pins that reach; the client-side list above is only the immediate-hide layer.
* **Asset-Level Keying:** Key suppression off the canonical `media_id` (or canonical asset URL/hash), **not** the topic or card instance ID.
* **Cross-Topic Enforcement:**
  * Before rendering any card in any topic feed, filter out any item whose `media_id` exists in `riffle_suppressed_media`.
  * If the reported asset is currently sitting in the pre-fetched client scroll queue/buffer for the current or other topics, purge it immediately.


## 6. Edge Cases
* **Duplicate Assets Across Topics:** Because suppression checks `media_id` (and optionally `source_url`) globally in `localStorage`, the same image appearing in another topic will never render again on that browser, and the reported-media store keeps it out of every other reader's pool.
* **Server Restart / Log Rotation:** Because `.log` is append-only on disk, entries persist across server restarts and can be tailed (`tail -f logs/reported_media.log`) or parsed anytime.
* **Offline / Failed Request:** Client-side suppression in `localStorage` still executes immediately even if the `POST /api/report` call fails.

---

## 7. Acceptance Criteria
- [ ] A `REPORT` button is visible in the bottom-right of the media info overlay.
- [ ] Tapping `REPORT` requires **only one tap** (no confirmation dialog or reason picker) and immediately dismisses/skips the media.
- [ ] Refreshing the page or switching to a different topic that contains the same `media_id` does not display the reported media.
- [ ] Every report affordance states that the asset is hidden for **every reader**, uses the same wording as the others, and never claims a reason the reader did not give.
- [ ] Each tap appends a single timestamped line containing the `media_id`, `topic`, and `source_url` to `logs/reported_media.log`.