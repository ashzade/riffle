# SmartScroll: UX/UI Fixes and Improvements

## Context for the agent
SmartScroll is a mobile-first web app for "guilt-free scrolling" through bite-sized, interesting facts on odd topics. Each topic is a short sequence of cards mixing video, images, and text. Core promises: **no AI summarization** (original source material only) and **all media is Creative Commons** with links to the origin.

Navigation model today: swipe down = next topic, swipe left = "Go Deeper", Next/Back buttons step through cards within a topic.

Before changing anything, inspect the codebase to identify the framework, styling approach, and existing components, and follow the existing conventions. Do not introduce new dependencies unless needed. Work through the items in priority order, and keep each item in its own commit.

---

## P0: Bugs and trust-breaking inconsistencies

### 1. Card counter and progress bar disagree
- **Problem:** The first card shows "1/10" and the last card shows "20/20". The progress bar fill also does not match the counter.
- **Change:** Derive the counter, segmented dots, and progress bar from one source of truth (the actual number of cards in the topic). Compute the total after the full card list is built, including the takeaways card.
- **Acceptance:** Counter, dots, and bar always agree. The last card reads N/N. No hardcoded totals.

### 2. Sparkle icon implies AI-generated content
- **Problem:** The sparkle icon beside every card label reads as "AI," contradicting the "No AI Summarization" promise.
- **Change:** Replace it with a neutral icon (e.g. a small book, quote mark, or document glyph). Use one icon consistently for card labels.
- **Acceptance:** No sparkle/AI-style iconography anywhere in the UI.

### 3. Truncated or incorrect copy
- **Problem:** Takeaway #2 ends with "noticed an interlocking." (a word is missing, likely "gear"). Some takeaway text overstates ("definitively proved", "completely disappeared").
- **Change:** Fix the truncation. Audit how takeaways are produced and rendered to check for clipped strings, and flag any content with absolute claims for review (do not rewrite factual content yourself; list the flagged items in the PR description).
- **Acceptance:** No sentences end mid-thought. Flagged claims are listed for a human editor.

### 4. Video loads as a black rectangle
- **Problem:** The video opens black and muted at 0:01 with no poster frame or loading state.
- **Change:** Show a poster image (use the source thumbnail or a first frame) until playback starts. Add a loading spinner and a visible "Tap to unmute" hint while muted. Add a captions toggle if a caption track exists.
- **Acceptance:** The video area is never an unexplained black box. The muted state is clearly indicated.

---

## P1: Navigation and gestures

### 5. Swipe direction is inverted relative to convention
- **Problem:** Swipe **down** for the next topic is the opposite of TikTok, Reels, and Shorts (swipe up = next). Users will likely swipe the wrong way.
- **Change:** Switch to **swipe up = next topic** and **swipe down = previous topic**. Update the onboarding copy, icons, and any hint text. Keep swipe left = Go Deeper. Make the direction a single config constant so it is easy to revisit.
- **Acceptance:** Swipe up advances to the next topic. All instructional copy matches. Buttons still work as gesture alternatives.

### 6. "Topic ↓" label looks like a dropdown
- **Problem:** The bottom-bar "Topic ↓" reads as a menu, not a gesture hint.
- **Change:** Replace it with an animated chevron that matches the new swipe direction, plus a subtle peek of the next topic's thumbnail or title at the screen edge. Respect `prefers-reduced-motion`.
- **Acceptance:** The label no longer reads as a dropdown. The hint animates unless reduced motion is on.

### 7. Go Deeper has no on-card affordance
- **Problem:** Swipe left is only explained during onboarding.
- **Change:** Add a small, persistent "Deeper ‹" edge tab (or a peeking card edge) on topic cards. Also expose it as a tappable control for non-gesture users.
- **Acceptance:** A new user can discover and trigger Go Deeper without having seen the onboarding.

### 8. End-of-topic screen has competing actions
- **Problem:** "Next Topic", "Up Next", and "Done" all compete. The filled primary button ("Done") ends the session.
- **Change:** Make one filled primary CTA: "Next: {topic title}" combined with the Up Next preview card (the card itself is tappable). Demote "Done" to a quiet text link. Keep Back as secondary.
- **Acceptance:** One clear primary action. Exiting is possible but visually quiet.

### 9. Onboarding is a wall of text
- **Problem:** Five text blocks before the first card.
- **Change:** Reduce the intro to the tagline plus a short animated gesture demo, with a single "Start Exploring" button. Move the "No AI Summarization" and "Creative Commons" points into compact badges. Teach the gestures with first-use coach marks on the first real card ("Swipe up for the next topic", "Swipe left to go deeper"), shown once and dismissible.
- **Acceptance:** The onboarding fits on one screen without scrolling at 375×667. Coach marks appear once per user (persist the flag).

---

## P2: Layout and visual polish

### 10. Dead space and floating content
- **Problem:** Card 3 has a large gap between the image and the text card. Text-only cards float in a large empty gradient.
- **Change:** Use consistent card layouts: media anchored to the top, text card anchored to the bottom (or vertically centered as a pair). Define 2 or 3 layout templates (media + text, text only, video + text) and reuse them.
- **Acceptance:** No gap larger than ~48px between media and its text. Text-only cards are vertically centered with a bounded height.

### 11. Pillarbox mismatch on images
- **Problem:** Portrait or narrow images show mismatched black bars on each side.
- **Change:** Render a blurred, scaled copy of the image as the container background (or sample the edge color), and `object-fit: contain` the sharp image on top.
- **Acceptance:** No hard color seams beside images of any aspect ratio.

### 12. Typography inconsistency
- **Problem:** Body text uses different faces and weights across cards, and the light weight is thin on the warm gradient.
- **Change:** Define type tokens (label, title, body, caption) and use them everywhere. Increase body weight to regular (400) or medium. Verify the mono label style is consistent.
- **Acceptance:** Body text uses one family and weight across all card types.

### 13. Low-contrast labels
- **Problem:** Small light-gray monospace labels (e.g. "HELLENISTIC ASTROPHYSICS") are hard to read.
- **Change:** Darken label color and increase size slightly so it meets WCAG AA contrast (4.5:1) on every background variant.
- **Acceptance:** Automated contrast check passes on all card backgrounds.

### 14. Pagination dots are tiny
- **Change:** Replace the dots with a thin segmented progress indicator and a readable "n/N". Keep the top progress bar or merge the two, but do not show both with conflicting information.

---

## P3: Media and attribution

### 15. Visible attribution
- **Problem:** Credits are hidden behind a small "i" button, even though CC licensing is a selling point.
- **Change:** Show a one-line credit under or over each media item: "Creator, License (CC BY-SA) ↗" linking to the origin. Keep the "i" button for full details. Truncate long names with an ellipsis, never drop the license.
- **Acceptance:** Every image and video displays creator and license without any tap.

### 16. WIKI button leaves the app
- **Change:** Open the Wikipedia link in an in-app sheet or a new tab that preserves scroll and card state. On return, the user lands on the same card.

### 17. Long videos break "bite-sized"
- **Change:** If a video is longer than ~30 seconds, default to a clip range (start/end timestamps from the content data if present) and show "Watch full video ↗". If no clip metadata exists, show the duration clearly and do not autoplay.

---

## P4: Accessibility checks
- Provide alt text for every image (from source metadata, with a fallback to the topic title).
- Ensure all gestures have button equivalents, with a minimum 44×44px tap target for Share, Info, Wiki, Back, and Next.
- Add visible focus states and a logical tab order.
- Respect `prefers-reduced-motion` for all animations, including swipe hints.
- Provide captions or a transcript link for video.
- Add `aria-live` or equivalent so screen readers announce the card change and the progress ("Card 2 of 10").

## Definition of done
- All P0 and P1 items are implemented and manually tested on a ~375px and a ~768px viewport.
- No regressions in the existing swipe, Next/Back, and Share behavior.
- The PR description lists changes per item number, anything skipped and why, and flagged content issues for human review.
