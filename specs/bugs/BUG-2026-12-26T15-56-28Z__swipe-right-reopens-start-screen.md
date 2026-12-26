# BUG-2026-12-26T15-56-28Z — Swipe-right on a first slide reopens the start screen

**Date:** 2026-12-26
**Severity:** medium
**Priority:** P2
**Scope:** `src/components/TopicRow.tsx` (touch + pointer handlers), `tests/swipeRightNoHelp.test.ts`
**Status:** fixed — 2026-12-26 (Story: t_c8547b24)
**Story:** t_c8547b24

## Symptom

Swiping (touch) or dragging (mouse/pointer) right on a topic card's first
slide reopened the help overlay, which renders the start/intro screen
(`IntroCard` in `mode="help"`). Readers who swiped right expecting a no-op
or a previous slide were dropped back to the start screen.

## Root cause

Two handlers in `TopicRow` mapped a rightward gesture at slide 0 to help:

- `handleTouchEnd`: `dx > cfg.helpSwipeMinDx && idx <= 0` called
  `onOpenHelpRef.current('swipe')` and recorded a `right_help` gesture,
  gated on `cfg.flags.introCadenceAndHelpGesture`.
- `handlePointerUp`: a rightward drag at index 0 did the same.

## Fix

- Removed the right-swipe branch from `handleTouchEnd`; right-swipe on
  slide 0 is now a no-op (no overlay, no `right_help` telemetry, no
  gesture-error record). The left-swipe-past-last-slide `recordGestureError('left', …)`
  is unchanged.
- Removed `handlePointerDown`/`handlePointerUp`/`handlePointerCancel` and
  their listeners — they existed solely for the right-drag → help trigger.
- Removed the now-dead `onOpenHelpRef`/`pointerStartRef`. The `onOpenHelp`
  prop itself stays: the a11y help control still calls `onOpenHelp('a11y')`,
  and FeedContainer's keyboard help paths are untouched.
- Kept the help overlay, first-visit intro cadence, and the
  `introCadenceAndHelpGesture` flag. Kept `helpSwipeMinDx` /
  `helpSwipeDominanceRatio` in `FeedConfig`: FeedContainer still uses them
  to close the help overlay on a left swipe, and `handleTouchEnd` still
  uses them for its threshold guard.

## Verification

- `tests/swipeRightNoHelp.test.ts` (3/3): pins that TopicRow contains no
  `right_help` / swipe-triggered `onOpenHelp`, while the a11y control and
  the left-swipe gesture error survive.
- Browser verification at 390×844: right-drag on slide 0 does not open the
  help overlay; left swipe still advances to slide 1; keyboard `?` help
  still opens the overlay. Screenshots + DOM evidence in the land report.
