/**
 * Gesture direction config (docs/smartscroll-ux-ui-fixes.md #5).
 *
 * The feed is a standard vertical stack — the next topic renders BELOW the
 * current one — so the platform-native mapping (same as TikTok / Reels /
 * Shorts) is: swipe UP = next topic, swipe DOWN = previous topic.
 *
 * All instructional copy, icons, and hint text derive from these constants
 * so the mapping can be revisited in one place.
 */
export type SwipeDirection = 'up' | 'down';

/** Direction the user swipes to advance to the NEXT topic. */
export const NEXT_TOPIC_SWIPE: SwipeDirection = 'up';

/** Direction the user swipes to return to the PREVIOUS topic. */
export const PREV_TOPIC_SWIPE: SwipeDirection = NEXT_TOPIC_SWIPE === 'up' ? 'down' : 'up';

/** Capitalized label for instructional copy ("Swipe Up for a new topic"). */
export const NEXT_TOPIC_SWIPE_LABEL =
  NEXT_TOPIC_SWIPE.charAt(0).toUpperCase() + NEXT_TOPIC_SWIPE.slice(1);
