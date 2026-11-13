# Agent Implementation Specification: SmartScroll (Riffle) Full-Bleed Card Layout

## Objective
Refactor the existing SmartScroll / Riffle card interface into a vertical, mobile-first, full-bleed media layout (inspired by modern full-bleed bottom-sheet cards), while strictly preserving the visual design system, typography, color palette, and component styling of the current SmartScroll UI.

---

## 1. Structural & Layout Architecture
* **Viewport & Container:** Full-height (`100dvh`), borderless/full-bleed card container with zero outer padding or margins.
* **Background Media Layer (`z-index: 0`):**
  * The image/media must occupy the upper and background portion of the screen edge-to-edge (`width: 100%`, `object-fit: cover`).
  * Ensure the media extends behind the rounded top corners of the bottom content sheet so there is no hard horizontal seam.
  * Keep any existing media info/attribution trigger (e.g., the subtle `(i)` badge) floating cleanly in the top-right corner over the media with sufficient contrast.
* **Bottom Overlay Content Sheet (`z-index: 10`):**
  * Anchor a solid light-surface card/sheet to the bottom of the viewport (`position: absolute` or `flex` bottom-aligned, overlapping the lower ~45–50% of the media).
  * Apply generous top-left and top-right border radii (`border-radius: 24px 24px 0 0` or `28px 28px 0 0`) to create a smooth bottom-sheet transition over the media.
  * Remove the old top header bar; consolidate all metadata, content, and navigation inside this unified bottom sheet.

---

## 2. Bottom Sheet Content Hierarchy (Top-to-Bottom)
Organize the interior of the bottom overlay sheet into four distinct, vertically stacked zones with clean breathing room (`20px–24px` horizontal padding):

1. **Topic Title:**
   * Primary bold heading (e.g., *"Ada Lovelace & The Analytical Engine"*).
   * Maintain the dark charcoal/near-black color (`#1A1A1A`) and crisp sans-serif weight from the existing SmartScroll UI.
2. **Metadata Row (Horizontal Flex Container):**
   * **Left:** Category pill/label in uppercase monospace/tracked sans-serif (e.g., `COMPUTATIONAL HISTORY` with its subtle quote/category icon).
   * **Right (Action Pills):** Compact, outlined pill buttons (`border: 1px solid #E2E2E2`, `border-radius: 999px`) matching the existing pill button style for:
     * **Source Outbound Link:** e.g., `WIKI ↗`
     * **Share Button:** e.g., `SHARE` with share icon
3. **Fact / Blurb Body:**
   * Readable, well-spaced body copy (`15px–16px`, `line-height: 1.55`, dark slate `#333333`) directly beneath the metadata row.
   * Maintain clean editorial typography without truncation unless exceeding max-height on very small viewports (in which case, allow internal scrolling within the body zone).
4. **Navigation Footer & Dot Bar (Pinned to Bottom of Sheet):**
   * Maintain the exact footer controls and styling from the current UI:
     * **Left:** Secondary navigation action (`Topic ↓` or topic switcher).
     * **Center:** Progress dot bar indicator (active elongated dark pill dot + inactive muted dots + `1/10` monospace counter).
     * **Right:** Primary CTA pill button (`Next →`) in solid dark charcoal/black (`#141414`) with white text and rounded pill corners.

---

## 3. Visual Design System & Look-and-Feel Rules
* **Surface & Background:** Crisp off-white / soft alabaster (`#FAFAFA` or `#FFFFFF`) for the overlay sheet—avoid translucent glassmorphism if it compromises text legibility; keep the sheet solid and tactile.
* **Typography:** Preserve the pairing of clean geometric/humanist sans-serif for titles and body copy, paired with uppercase tracked/monospace micro-labels for categories, counters (`1/10`), and utility pills (`WIKI`, `SHARE`).
* **Borders & Elevation:** Use subtle `1px solid` light-gray borders (`#E5E5E5`) on pill buttons and a soft upward drop shadow (`0 -8px 24px rgba(0, 0, 0, 0.08)`) on the overlay sheet to separate it cleanly from the full-bleed artwork.

---

## 4. Responsive & Edge-Case Handling
* **Variable Media Aspect Ratios:** Because full-bleed images may be portrait, square, or landscape, use `object-fit: cover` with `object-position: center 20%` (to protect faces and primary subjects in portraits) and allow the bottom sheet to smoothly overlap the lower portion of the frame.
* **Safe Areas:** Respect mobile viewport safe-area insets (`env(safe-area-inset-top)` for floating media badges and `env(safe-area-inset-bottom)` for the bottom navigation bar).