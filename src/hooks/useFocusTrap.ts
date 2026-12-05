/**
 * The single home of the focus-containment question (story e07s02): how focus
 * stays inside an open aria-modal overlay and comes back where it came from.
 * One seam, three consumers (help overlay, SavedDrawer, viewer image modal) —
 * consumers never re-decide containment themselves. Mirrors the e09
 * reduced-motion seam pattern (useReducedMotion.ts): hand-written, no new
 * dependency, plus one non-hook pure predicate for the decisions that can be
 * graded without a DOM.
 */

import { useEffect, type RefObject } from 'react';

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

const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Live-trap registry — the routing side of containment. While any aria-modal
 * overlay holds the trap, the deck must not advance (e07s02 AC1: ArrowRight
 * must not swipe the deck out from under the drawer). The consumers live in
 * different components (help overlay in FeedContainer, drawer in App, image
 * modal inside the viewer), so the seam itself keeps the record instead of
 * plumbing a boolean through three prop chains.
 */
let activeTrapCount = 0;

/** Claim a trap slot; the returned function releases it (idempotent-safe). */
export function acquireFocusTrap(): () => void {
  activeTrapCount += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    activeTrapCount -= 1;
  };
}

/** True while at least one overlay holds the focus trap. */
export function isAnyOverlayTrapped(): boolean {
  return activeTrapCount > 0;
}

export interface FocusTrapOptions {
  /** The overlay is open and the trap governs focus. */
  active: boolean;
  /**
   * The element(s) behind the overlay, named at activation time (deferred to
   * a getter because overlays portal to document.body and their background —
   * typically the app root — is not a prop). Inert while active: not
   * focusable, not pointable, hidden from the a11y tree.
   */
  getBackground: () => HTMLElement | null;
  /**
   * Where focus returns on deactivation. Defaults to the element focused at
   * activation (the help overlay's opener is a keypress, so the last-focused
   * element is the honest target); overlays with a named opener (drawer
   * trigger, viewer poster) pass it here instead.
   */
  restoreFocusTo?: () => HTMLElement | null;
  /**
   * Where focus lands on activation. Defaults to the first focusable inside
   * the container; overlays whose first DOM focusable is not the right
   * landing spot (the drawer's invisible scrim) point it at the honest one.
   */
  initialFocus?: () => HTMLElement | null;
}

/**
 * Keep focus inside `containerRef` while active: move focus in on activation,
 * cycle Tab/Shift+Tab within the container, set `inert` on the named
 * background, and restore focus to the opener on deactivation. Existing close
 * paths (Escape handlers, scrim, close button) keep closing — this seam only
 * adds containment around them.
 */
export function useFocusTrap(
  containerRef: RefObject<HTMLElement | null>,
  { active, getBackground, restoreFocusTo, initialFocus }: FocusTrapOptions,
): void {
  useEffect(() => {
    if (!active) return;
    const container = containerRef.current;
    if (!container) return;

    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const releaseTrap = acquireFocusTrap();

    // Move focus into the overlay. A container with no focusables still needs
    // somewhere to hold focus so Tab cannot escape — manage tabindex=-1 for
    // that case only, and undo it on deactivation.
    const focusables = (): HTMLElement[] =>
      Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
    const managedTabindex =
      !container.hasAttribute('tabindex') &&
      !container.matches('button, a[href], input, select, textarea');
    if (managedTabindex) container.setAttribute('tabindex', '-1');
    const landing = initialFocus?.() ?? focusables()[0] ?? container;
    landing.focus();

    const background = getBackground();
    if (background) background.inert = true;

    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Tab') return;
      const list = focusables();
      const activeEl = document.activeElement;
      const currentIndex = activeEl instanceof HTMLElement ? list.indexOf(activeEl) : -1;
      const next = nextFocusIndex(currentIndex, list.length, event.shiftKey);
      event.preventDefault();
      (next >= 0 ? list[next] : container).focus();
    };
    container.addEventListener('keydown', onKeyDown);

    return () => {
      releaseTrap();
      container.removeEventListener('keydown', onKeyDown);
      // Release inert BEFORE restoring focus: the drawer's restore target
      // (its trigger in the top chrome) lives inside the inert background.
      if (background) background.inert = false;
      if (managedTabindex) container.removeAttribute('tabindex');
      const target = restoreFocusTo?.() ?? opener;
      target?.focus();
    };
    // The option callbacks are intentionally not dependencies: consumers may
    // pass inline closures, and re-running the trap on every render would
    // churn focus mid-overlay.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, containerRef]);
}
