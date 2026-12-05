/**
 * The single home of the focus-containment question (story e07s02): how focus
 * stays inside an open aria-modal overlay and comes back where it came from.
 * One seam, three consumers (help overlay, SavedDrawer, viewer image modal) —
 * consumers never re-decide containment themselves. Mirrors the e09
 * reduced-motion seam pattern (useReducedMotion.ts): hand-written, no new
 * dependency, plus one non-hook pure predicate for the decisions that can be
 * graded without a DOM.
 */

/**
 * Pure focus-cycling decision: where Tab (backwards=false) or Shift+Tab
 * (backwards=true) goes among `count` focusables when the currently focused
 * one is at `currentIndex` (-1 when focus is outside the container).
 *
 * Contract: the index always stays inside [0, count-1] once inside, wraps at
 * both ends so Tab can never step out of the overlay, and a container with no
 * focusables has nowhere to go (-1, never a phantom slot).
 */
export function nextFocusIndex(currentIndex: number, count: number, backwards: boolean): number {
  if (count <= 0) return -1;
  if (currentIndex < 0) return backwards ? count - 1 : 0;
  return backwards ? (currentIndex - 1 + count) % count : (currentIndex + 1) % count;
}
