import React, { useRef, useEffect, useState, useCallback, useMemo, useLayoutEffect } from 'react';
import { TopicDirectoryItem } from '../types';
import { TopicRow } from './TopicRow';
import { IntroCard } from './cards/IntroCard';
import { RetiredLandingCard } from './RetiredLandingCard';
import { LoadingSlide } from './LoadingSlide';
import { EndOfPicksSlide } from './EndOfPicksSlide';
import type { FeedExhaustion } from '../services/feedService';
import type { NarrativeGroup } from '../data/curationConfig';
import { telemetryQueue } from '../services/telemetryService';
import { ReplacementMedia } from '../services/mediaSuppression';
import { getFeedConfig } from '../config/feedConfig';
import { chapterFooterState, type TopicChapterState } from '../utils/chapterPromise';
import { isChapterExtensionCard } from '../utils/topicDeck';
import { prefersReducedMotion } from '../hooks/useReducedMotion';
import { useFocusTrap, isAnyOverlayTrapped } from '../hooks/useFocusTrap';

// Row layout inside the vertical snap container when showIntroRow is true:
//   children[0]                 → IntroCard (onboarding)
//   children[i + rowOffset]     → topic i (rowOffset = showIntroRow ? 1 : 0)
//   children[topics.length + rowOffset] → terminal loading slide
// activeTopicIndex === -1 means the intro card is the active row.
const INTRO_ROW_INDEX = -1;
// Start prefetching the next batch when the user is within this many topics
// OR within PREFETCH_CARD_THRESHOLD horizontal cards of the end of the fetched
// topics so new topics resolve before reaching the terminal loading slide.
const PREFETCH_TOPIC_THRESHOLD = 3;
const PREFETCH_CARD_THRESHOLD = 3;

/**
 * Row windowing (memory management).
 *
 * The feed used to mount a full `<TopicRow>` — every slide, poster image,
 * ambient blur layer, `<video>` and YouTube `<iframe>` — for *every* topic
 * ever fetched (batches of 10, appended forever). After a few topics the page
 * held several hundred full-screen subtrees and dozens of live media elements;
 * mobile Safari / Chrome then throttled, stuttered, and finally killed the
 * tab (visible to the user as an automatic refresh).
 *
 * Only rows in `[active - BEFORE, active + AFTER]` mount real content; the
 * rest render an identically-sized empty snap section. Placeholders keep
 * `container.children[index + rowOffset]` and the
 * `Math.round(scrollTop / height)` row math intact, so scrolling, snapping,
 * deep links, jumps and the terminal loading slide all behave exactly as
 * before — while the DOM stays constant-size no matter how deep the reader
 * goes.
 */
const ROW_WINDOW_BEFORE = 2;
const ROW_WINDOW_AFTER = 2;

interface FeedContainerProps {
  topics: TopicDirectoryItem[];
  savedCardIds: Set<string>;
  onSaveToggle: (cardId: string) => void;
  onLoadMoreTopics: (options?: { force?: boolean }) => void;
  onActiveTopicChange: (topic: TopicDirectoryItem) => void;
  isLoadingMoreTopics?: boolean;
  loadMoreFailed?: boolean;
  onRetryLoadMoreTopics?: () => void;
  /** e12s05 (ADR-0013 §5.7): the server's exhaustion fact for an exhausted
   *  ACTIVE topic filter. When present, the terminal slide becomes the
   *  EndOfPicksSlide (broadening exits) instead of the bare LoadingSlide.
   *  Gated upstream — App only sets it when FF_TOPIC_ONBOARDING is ON. */
  feedExhaustion?: FeedExhaustion | null;
  /** e12s05: the reader's current topic filter — EndOfPicksSlide excludes these
   *  from its quick-add chips (an "add" is never a dead end), and LoadingSlide
   *  filters its "Coming up" chips to match. */
  selectedTopicGroups?: readonly NarrativeGroup[];
  /** Live servable groups from `/api/topics/serving-groups` for accurate
   *  "Coming up" chips on LoadingSlide (null while pending or unavailable). */
  servingTopicGroups?: readonly NarrativeGroup[] | null;
  /** Optional ranked group order from `/api/topics/ranked-catalog` for
   *  "Coming up" chips on LoadingSlide. */
  rankedTopicGroups?: readonly NarrativeGroup[] | null;
  /** e12s05: quick-add one group + refetch (EndOfPicksSlide chip tap). */
  onAddTopic?: (group: NarrativeGroup) => void;
  /** e12s05: open the topic editor (EndOfPicksSlide "Edit topics"). */
  onEditTopics?: () => void;
  /** e12s05: clear the filter + refetch (EndOfPicksSlide "Show everything"). */
  onShowEverything?: () => void;
  /** Topic IDs whose facts fetch returned nothing new (deck will not grow) */
  completedFactTopicIds?: Set<string>;
  /** Reports horizontal deck progress (v2 §4.2 state persistence) */
  onActiveFactIndexChange?: (topicId: string, index: number, total: number, sourceUrl?: string) => void;
  /** Reports whether the currently visible slide is a summary card */
  onActiveSummaryChange?: (isSummary: boolean) => void;
  /** Saved slide index for a topic (resume support, v2 §4.2) */
  initialFactIndexFor?: (topicId: string) => number;
  /**
   * Related-topics graph (docs/riffle-improvements.md §3) + V1 rabbit hole
   * (docs/v2/phase_5 task 1): `id` present = server-resolved related topic.
   */
  onRelatedTopicClick?: (title: string, id?: string) => void | Promise<boolean | void>;
  /** V1 device-only Save toggle (docs/v2/phase_5 task 2): saved topic ids. */
  savedTopicIds?: ReadonlySet<string>;
  onToggleSave?: (topicId: string) => void;
  /**
   * V1 rabbit-hole / back-to-feed / saved-drawer navigation (docs/v2/phase_5
   * task 1): command a smooth vertical jump to a topic row by id. When
   * `resetToFirst`, the row's horizontal deck is also re-centered on Slide 0.
   * Absent/unchanged nonce = no-op; unknown topic id = no-op (App inserts
   * the topic first when needed).
   */
  jumpToTopicRequest?: { topicId: string; resetToFirst?: boolean; nonce: number };
  /**
   * Deep-link target (docs/riffle-improvements.md §4): the id of the topic
   * to land on immediately (skipping the intro row) when a shared `/?t=` link
   * is opened.
   */
  initialTopicId?: string;
  /**
   * Replacement media for a reported card (docs/media-reporting.md): the
   * server cascade resolved a new asset; App merges it into topics state.
   */
  onMediaReplaced?: (topicId: string, cardId: string, media: ReplacementMedia) => void;
  /** Section 2: Whether the full-screen IntroCard mounts as Row 0 */
  showIntroRow?: boolean;
  /** Reports whether the intro row is the currently snapped (active) row —
   *  true only while Row 0 is visible, not merely mounted. */
  onIntroVisibilityChange?: (visible: boolean) => void;
  /**
   * V1 retired shared-link landing (docs/v2/phase_4 task 2): the deep-linked
   * topic was retired/unknown — mount the landing card as the first row.
   */
  retiredLanding?: boolean;
  /** Topic title from the shared URL for the landing card (best effort). */
  retiredTopicTitle?: string | null;
  /** Called once onboarding is dismissed via CTA button or vertical swipe */
  onOnboardingComplete?: (method: 'button' | 'swipe') => void;
  /** Called whenever the on-demand Help overlay is opened */
  onHelpOpened?: (trigger: 'swipe' | 'keyboard' | 'a11y') => void;
  /** Called when vertical topic navigation occurs (swipe vs button) */
  onVerticalNavigation?: (method: 'swipe' | 'button') => void;
  /**
   * V1 "Dive deeper" (docs/v2/phase_4 task 4): per-topic chapter state
   * (App-owned) — hasMore drives the CTA, loading the inline spinner.
   */
  keepReadingTopicState?: Record<string, TopicChapterState>;
  /** Fetch the next chapter batch for a topic. */
  keepReadingForTopic?: (topicId: string) => void;
  /** Advance request for the horizontal carousel (first new slide). */
  keepReadingAdvanceTopic?: { topicId: string; cardId: string; nonce: number };

  /** Number of topics read today, shown on the terminal loading screen */
  readTodayCount?: number;
  /** True when the visitor has not previously dismissed onboarding on this device */
  isFirstVisit?: boolean;
}

/**
 * Story e07s01 (specs/epics/e07-keyboard-parity/e07s01-deck-key-guard.md):
 * the navigator's deck-key decision as one pure predicate, so a held key
 * (e.repeat), an in-flight IME composition (e.isComposing), or a focused
 * editable target never drive the deck. Exported for tests/deckKeyboardInput.test.ts;
 * the keydown handler's typing guard consults it once, before every branch.
 */
// eslint-disable-next-line react-refresh/only-export-components -- e07s01 pins the predicate here; HMR cost is one file
export function shouldHandleDeckNavKey(
  event: { repeat: boolean; isComposing: boolean },
  targetTag: string,
): boolean {
  if (event.repeat || event.isComposing) return false;
  return !['input', 'textarea', 'select', 'contenteditable'].includes(targetTag);
}

export const FeedContainer: React.FC<FeedContainerProps> = ({
  topics,
  savedCardIds,
  onSaveToggle,
  onLoadMoreTopics,
  onActiveTopicChange,
  isLoadingMoreTopics = false,
  loadMoreFailed = false,
  onRetryLoadMoreTopics,
  completedFactTopicIds,
  onActiveFactIndexChange,
  onActiveSummaryChange,
  initialFactIndexFor,
  onRelatedTopicClick,
  savedTopicIds,
  onToggleSave,
  jumpToTopicRequest,
  initialTopicId,
  onMediaReplaced,
  showIntroRow = true,
  onIntroVisibilityChange,
  retiredLanding = false,
  retiredTopicTitle,
  onOnboardingComplete,
  onHelpOpened,
  onVerticalNavigation,
  keepReadingTopicState,
  keepReadingForTopic,
  keepReadingAdvanceTopic,
  readTodayCount = 0,
  isFirstVisit,
  feedExhaustion = null,
  selectedTopicGroups,
  servingTopicGroups = null,
  rankedTopicGroups = null,
  onAddTopic,
  onEditTopics,
  onShowEverything,
}) => {
  const mountTimeRef = useRef<number>(
    typeof performance !== 'undefined' ? performance.now() : Date.now()
  );
  const firstTtfcSentRef = useRef(false);
  // V1 (docs/v2/phase_4 task 2): the retired landing card takes the same
  // "front row" slot as the intro (they are mutually exclusive in practice).
  const hasFrontRow = retiredLanding || showIntroRow;
  const rowOffset = hasFrontRow ? 1 : 0;
  const verticalContainerRef = useRef<HTMLDivElement>(null);
  const [activeTopicIndex, setActiveTopicIndex] = useState<number>(() =>
    initialTopicId ? 0 : hasFrontRow ? INTRO_ROW_INDEX : 0
  );
  const activeTopicIndexRef = useRef<number>(
    initialTopicId ? 0 : hasFrontRow ? INTRO_ROW_INDEX : 0
  );
  const activeFactIndexRef = useRef<number>(0);
  const pendingAutoAdvanceRef = useRef(false);
  const prevTopicsLengthRef = useRef(topics.length);
  const [isWaitingForNextTopic, setIsWaitingForNextTopic] = useState(false);
  const isWaitingForNextTopicRef = useRef(false);
  const [loaderTransition, setLoaderTransition] = useState<{
    targetIndex: number;
    animating: boolean;
  } | null>(null);

  const [helpOverlayOpen, setHelpOverlayOpen] = useState(false);
  const [helpOverlayEntered, setHelpOverlayEntered] = useState(false);
  const helpOverlayOpenRef = useRef(false);
  const helpOverlayRef = useRef<HTMLDivElement>(null);
  // e07s02: the help overlay's aria-modal promise is kept by the one
  // focus-containment seam. The opener is a keypress (?/h), so restore
  // defaults to the last-focused element captured at open; the background is
  // the deck scroller behind the full-height overlay.
  useFocusTrap(helpOverlayRef, {
    active: helpOverlayOpen,
    getBackground: () => verticalContainerRef.current,
  });
  const helpTouchStartRef = useRef<{ x: number; y: number } | null>(null);
  const helpPointerStartRef = useRef<{ x: number; y: number; pointerId: number } | null>(null);

  const onboardingCompletedRef = useRef(Boolean(initialTopicId) || !showIntroRow);
  const introShownLoggedRef = useRef(false);
  const lastViewedTopicIdRef = useRef<string | null>(null);
  const buttonTriggeredVerticalAtRef = useRef<number>(0);
  const verticalTouchStartRef = useRef<{ x: number; y: number } | null>(null);
  const scrollingToLoaderRef = useRef(false);
  const scrollingToLoaderAtRef = useRef<number>(0);
  const snapRestoreRafRef = useRef<number | null>(null);

  const onActiveTopicChangeRef = useRef(onActiveTopicChange);
  const onLoadMoreTopicsRef = useRef(onLoadMoreTopics);
  const onOnboardingCompleteRef = useRef(onOnboardingComplete);
  const onHelpOpenedRef = useRef(onHelpOpened);
  const onIntroVisibilityChangeRef = useRef(onIntroVisibilityChange);
  useEffect(() => {
    onIntroVisibilityChangeRef.current = onIntroVisibilityChange;
  }, [onIntroVisibilityChange]);

  // Intro visibility follows the snapped row, not mounting: activeTopicIndex
  // is INTRO_ROW_INDEX only while Row 0 is the active snap row.
  useEffect(() => {
    onIntroVisibilityChangeRef.current?.(Boolean(showIntroRow) && activeTopicIndex === INTRO_ROW_INDEX);
  }, [showIntroRow, activeTopicIndex]);

  const onVerticalNavigationRef = useRef(onVerticalNavigation);
  const onActiveSummaryChangeRef = useRef(onActiveSummaryChange);
  const topicsLengthRef = useRef(topics.length);
  const horizontalNavMapRef = useRef<Map<string, { next: (origin?: 'keyboard') => void; prev: () => void }>>(new Map());

  const registerHorizontalNav = useCallback(
    (topicId: string, nav: { next: (origin?: 'keyboard') => void; prev: () => void } | null) => {
      if (nav) {
        horizontalNavMapRef.current.set(topicId, nav);
      } else {
        horizontalNavMapRef.current.delete(topicId);
      }
    },
    []
  );

  useEffect(() => {
    onActiveTopicChangeRef.current = onActiveTopicChange;
  }, [onActiveTopicChange]);

  useEffect(() => {
    onLoadMoreTopicsRef.current = onLoadMoreTopics;
  }, [onLoadMoreTopics]);

  useEffect(() => {
    onOnboardingCompleteRef.current = onOnboardingComplete;
  }, [onOnboardingComplete]);

  useEffect(() => {
    onHelpOpenedRef.current = onHelpOpened;
  }, [onHelpOpened]);

  useEffect(() => {
    onVerticalNavigationRef.current = onVerticalNavigation;
  }, [onVerticalNavigation]);

  useEffect(() => {
    onActiveSummaryChangeRef.current = onActiveSummaryChange;
  }, [onActiveSummaryChange]);

  useEffect(() => {
    topicsLengthRef.current = topics.length;
  }, [topics.length]);

  useEffect(() => {
    activeTopicIndexRef.current = activeTopicIndex;
  }, [activeTopicIndex]);

  const onRetryLoadMoreTopicsRef = useRef(onRetryLoadMoreTopics);
  useEffect(() => {
    onRetryLoadMoreTopicsRef.current = onRetryLoadMoreTopics;
  }, [onRetryLoadMoreTopics]);

  useEffect(() => {
    isWaitingForNextTopicRef.current = isWaitingForNextTopic;
  }, [isWaitingForNextTopic]);

  useEffect(() => {
    if (!loaderTransition) return;
    if (!loaderTransition.animating) {
      let raf2 = 0;
      const raf1 = requestAnimationFrame(() => {
        raf2 = requestAnimationFrame(() => {
          setLoaderTransition((prev) => (prev ? { ...prev, animating: true } : null));
        });
      });
      return () => {
        cancelAnimationFrame(raf1);
        cancelAnimationFrame(raf2);
      };
    }
    const doneTimer = setTimeout(() => {
      setLoaderTransition(null);
    }, 360);
    return () => clearTimeout(doneTimer);
  }, [loaderTransition]);

  useEffect(() => {
    return () => {
      if (snapRestoreRafRef.current !== null) {
        cancelAnimationFrame(snapRestoreRafRef.current);
        snapRestoreRafRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    helpOverlayOpenRef.current = helpOverlayOpen;
  }, [helpOverlayOpen]);

  // Log INTRO_SHOWN once when onboarding Row 0 mounts on startup
  useEffect(() => {
    if (showIntroRow && !initialTopicId && !introShownLoggedRef.current) {
      introShownLoggedRef.current = true;
      telemetryQueue.recordIntroShown();
    }
  }, [showIntroRow, initialTopicId]);

  const openHelp = useCallback((trigger: 'swipe' | 'keyboard' | 'a11y') => {
    if (helpOverlayOpenRef.current) return;
    setHelpOverlayOpen(true);
    setHelpOverlayEntered(false);
    requestAnimationFrame(() => {
      setHelpOverlayEntered(true);
    });
    telemetryQueue.recordHelpOpened(trigger);
    onHelpOpenedRef.current?.(trigger);
  }, []);

  const closeHelp = useCallback(() => {
    if (!helpOverlayOpenRef.current) return;
    setHelpOverlayEntered(false);
    const reducedMotion = prefersReducedMotion();
    if (reducedMotion) {
      setHelpOverlayOpen(false);
    } else {
      setTimeout(() => {
        setHelpOverlayOpen(false);
      }, 180);
    }
  }, []);

  // Deep-link landing (docs/riffle-improvements.md §4): when opened from a
  // shared `/?t=<cardId>` link, land directly on that topic (skipping the intro
  // row). Runs in a layout effect so the jump happens before paint (no intro
  // flash). One-shot on mount.
  useLayoutEffect(() => {
    if (!initialTopicId) return;
    const idx = topics.findIndex((t) => t.id === initialTopicId);
    if (idx === -1) return;
    setActiveTopicIndex(idx);
    activeTopicIndexRef.current = idx;
    const row = verticalContainerRef.current?.children[idx + rowOffset] as HTMLElement | undefined;
    if (row) row.scrollIntoView({ behavior: 'auto', block: 'start' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Notify initial active topic once slot 0 exists (repeat visit < 14d, no
  // intro row). V1 boot reveal: the feed is intentionally empty while the
  // first live batch loads, so this waits for the first real row instead of
  // firing on an empty mount — and still fires at most once.
  const initialActiveNotifiedRef = useRef(false);
  useEffect(() => {
    if (initialActiveNotifiedRef.current) return;
    if (showIntroRow || initialTopicId) return;
    const first = topics[0];
    if (!first) return;
    initialActiveNotifiedRef.current = true;
    onActiveTopicChangeRef.current(first);
  }, [topics, showIntroRow, initialTopicId]);

  // Scroll vertically to specific topic index smoothly (offset by rowOffset)
  const scrollToTopic = useCallback((index: number) => {
    const container = verticalContainerRef.current;
    if (!container) return;

    if (snapRestoreRafRef.current !== null) {
      cancelAnimationFrame(snapRestoreRafRef.current);
      snapRestoreRafRef.current = null;
    }
    container.style.scrollSnapType = '';

    buttonTriggeredVerticalAtRef.current = Date.now();
    const currentTopic =
      activeTopicIndexRef.current >= 0 ? topics[activeTopicIndexRef.current] : undefined;
    const currentCardId =
      currentTopic?.cardId ?? currentTopic?.cards[0]?.id ?? currentTopic?.id;
    telemetryQueue.recordGestureUsed('button', currentCardId, currentTopic?.id);
    onVerticalNavigationRef.current?.('button');

    // Negative index → scroll back up to intro card if present, otherwise clamp at Topic 0
    if (index < 0) {
      scrollingToLoaderRef.current = false;
      pendingAutoAdvanceRef.current = false;
      isWaitingForNextTopicRef.current = false;
      setIsWaitingForNextTopic(false);
      if (showIntroRow) {
        const introRow = container.children[0] as HTMLElement;
        if (introRow) {
          introRow.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
      }
      return;
    }

    // When requesting beyond prefetched topics (clicking "Next Topic" on the last topic)
    if (index >= topics.length) {
      scrollingToLoaderRef.current = true;
      scrollingToLoaderAtRef.current = Date.now();
      pendingAutoAdvanceRef.current = true;
      isWaitingForNextTopicRef.current = true;
      setIsWaitingForNextTopic(true);
      onLoadMoreTopics({ force: true });

      // Immediately scroll down to the terminal loading animation slide
      const loaderCard = container.children[topics.length + rowOffset] as HTMLElement;
      if (loaderCard) {
        loaderCard.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
      return;
    }

    scrollingToLoaderRef.current = false;
    pendingAutoAdvanceRef.current = false;
    isWaitingForNextTopicRef.current = false;
    setIsWaitingForNextTopic(false);
    const bounded = Math.max(0, Math.min(index, topics.length - 1));
    const targetRow = container.children[bounded + rowOffset] as HTMLElement;
    if (targetRow) {
      targetRow.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }, [topics, onLoadMoreTopics, showIntroRow, rowOffset]);

  // V1 rabbit-hole / back-to-feed / saved-drawer jump (docs/v2/phase_5 task 1):
  // command a smooth vertical jump to a topic row by id, optionally re-centering
  // the row's horizontal deck on Slide 0. The App owns the request (with a
  // monotonic nonce); this effect is a pure translator to row indices.
  const jumpSlideTargetRef = useRef<{ topicId: string; cardId: string; nonce: number } | null>(null);
  const prevJumpNonceRef = useRef(0);
  useEffect(() => {
    if (!jumpToTopicRequest) return;
    if (jumpToTopicRequest.nonce === prevJumpNonceRef.current) return;
    const { topicId, resetToFirst } = jumpToTopicRequest;
    const idx = topics.findIndex((t) => t.id === topicId);
    if (idx < 0) return; // topic not in the feed yet (wait for App insert commit)
    prevJumpNonceRef.current = jumpToTopicRequest.nonce;
    scrollToTopic(idx);
    if (resetToFirst) {
      const firstSlideId = topics[idx].cards?.[0]?.id ?? topics[idx].cardId ?? topics[idx].id;
      jumpSlideTargetRef.current = { topicId, cardId: firstSlideId, nonce: jumpToTopicRequest.nonce };
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jumpToTopicRequest?.nonce, topics]);

  // Automatically advance from the loading slide to the newly fetched topic
  // with an upward swipe-like transition. Disabling scroll-snap across layout
  // and the first paint frame prevents the browser from re-snapping onto the
  // pushed-down LoadingSlide and bouncing back.
  useLayoutEffect(() => {
    const prevLen = prevTopicsLengthRef.current;
    prevTopicsLengthRef.current = topics.length;
    if (topics.length <= prevLen) return;

    const container = verticalContainerRef.current;
    const height = container ? (container.clientHeight || window.innerHeight) : 0;
    const currentChild = container && height > 0 ? Math.round(container.scrollTop / height) : -1;
    const isOnLoaderSlide = currentChild >= prevLen + rowOffset;
    const wasWaiting =
      pendingAutoAdvanceRef.current || isWaitingForNextTopicRef.current || isOnLoaderSlide;

    if (!wasWaiting) return;

    scrollingToLoaderRef.current = false;
    pendingAutoAdvanceRef.current = false;
    isWaitingForNextTopicRef.current = false;
    setIsWaitingForNextTopic(false);

    if (activeTopicIndexRef.current >= prevLen - 1 || isOnLoaderSlide) {
      const targetTopicIndex = prevLen;
      if (container && height > 0) {
        if (snapRestoreRafRef.current !== null) {
          cancelAnimationFrame(snapRestoreRafRef.current);
          snapRestoreRafRef.current = null;
        }
        container.style.scrollSnapType = 'none';
        void container.offsetHeight;
        const targetRow = container.children[targetTopicIndex + rowOffset] as HTMLElement | undefined;
        const targetTop = targetRow
          ? container.scrollTop + (targetRow.getBoundingClientRect().top - container.getBoundingClientRect().top)
          : (targetTopicIndex + rowOffset) * height;
        container.scrollTo({ top: targetTop, behavior: 'auto' });
        snapRestoreRafRef.current = requestAnimationFrame(() => {
          snapRestoreRafRef.current = null;
          if (Math.abs(container.scrollTop - targetTop) > 1) {
            container.scrollTo({ top: targetTop, behavior: 'auto' });
          }
          container.style.scrollSnapType = '';
        });
      }

      buttonTriggeredVerticalAtRef.current = Date.now();
      setActiveTopicIndex(targetTopicIndex);
      activeTopicIndexRef.current = targetTopicIndex;
      if (topics[targetTopicIndex]) {
        onActiveTopicChangeRef.current(topics[targetTopicIndex]);
      }

      const reducedMotion = prefersReducedMotion();
      if (!reducedMotion) {
        setLoaderTransition({ targetIndex: targetTopicIndex, animating: false });
      }
    }
  }, [topics, rowOffset]);

  // Trigger prefetch whenever the user advances within PREFETCH_TOPIC_THRESHOLD
  // topics of the bottom (covers scroll, keyboard, button nav, and auto-advance from loader).
  useEffect(() => {
    if (
      activeTopicIndex >= 0 &&
      topics.length > 0 &&
      activeTopicIndex >= topics.length - PREFETCH_TOPIC_THRESHOLD
    ) {
      onLoadMoreTopicsRef.current();
    }
  }, [activeTopicIndex, topics.length]);

  // Track active topic via vertical scroll events
  useEffect(() => {
    const container = verticalContainerRef.current;
    if (!container) return;

    let timeoutId: any = null;

    const handleScroll = () => {
      clearTimeout(timeoutId);
      timeoutId = setTimeout(() => {
        const scrollTop = container.scrollTop;
        const height = container.clientHeight || window.innerHeight;
        const childIndex = Math.round(scrollTop / height);
        const currentLength = topicsLengthRef.current;

        // User scrolled directly onto the terminal loading slide
        if (childIndex >= currentLength + rowOffset) {
          scrollingToLoaderRef.current = false;
          pendingAutoAdvanceRef.current = true;
          isWaitingForNextTopicRef.current = true;
          setIsWaitingForNextTopic(true);
          onActiveSummaryChangeRef.current?.(false);
          onLoadMoreTopicsRef.current({ force: true });
          return;
        }

        // If user scrolls back up into regular rows, cancel any pending auto-advance
        if (childIndex < currentLength + rowOffset) {
          if (
            !scrollingToLoaderRef.current ||
            Date.now() - scrollingToLoaderAtRef.current >= 900
          ) {
            scrollingToLoaderRef.current = false;
            pendingAutoAdvanceRef.current = false;
            isWaitingForNextTopicRef.current = false;
            setIsWaitingForNextTopic(false);
          }
        }

        // childIndex 0 is the front row (intro or retired landing) when hasFrontRow
        if (hasFrontRow && childIndex === 0) {
          if (activeTopicIndexRef.current !== INTRO_ROW_INDEX) {
            const wasButton = Date.now() - buttonTriggeredVerticalAtRef.current < 900;
            if (!wasButton) {
              telemetryQueue.recordGestureUsed('down');
            }
            activeTopicIndexRef.current = INTRO_ROW_INDEX;
            setActiveTopicIndex(INTRO_ROW_INDEX);
            onActiveSummaryChangeRef.current?.(false);
          }
          return;
        }

        const topicIndex = childIndex - rowOffset;

        if (topicIndex !== activeTopicIndexRef.current && topicIndex >= 0 && topicIndex < currentLength) {
          const prevTopicIndex = activeTopicIndexRef.current;
          const wasButton = Date.now() - buttonTriggeredVerticalAtRef.current < 900;
          activeTopicIndexRef.current = topicIndex;
          setActiveTopicIndex(topicIndex);
          const activeTopic = topics[topicIndex];
          const activeCardId =
            activeTopic?.cardId ?? activeTopic?.cards[0]?.id ?? activeTopic?.id;
          activeFactIndexRef.current = initialFactIndexFor?.(activeTopic.id) ?? 0;

          if (!onboardingCompletedRef.current && !wasButton) {
            onboardingCompletedRef.current = true;
            telemetryQueue.recordOnboardingCompleted('swipe');
            telemetryQueue.recordIntroDismissed('swipe');
            onOnboardingCompleteRef.current?.('swipe');
          }

          if (!wasButton) {
            telemetryQueue.recordGestureUsed(
              topicIndex > prevTopicIndex ? 'up' : 'down',
              activeCardId,
              activeTopic?.id
            );
            onVerticalNavigationRef.current?.('swipe');
          }

          if (activeTopic) {
            onActiveTopicChangeRef.current(activeTopic);
          }

          // Prefetch check: When within PREFETCH_TOPIC_THRESHOLD topics of bottom, load more topics
          if (topicIndex >= currentLength - PREFETCH_TOPIC_THRESHOLD) {
            onLoadMoreTopicsRef.current();
          }
        }
      }, 50);
    };

    const handleTouchStart = (e: TouchEvent) => {
      scrollingToLoaderRef.current = false;
      const t = e.touches[0];
      if (!t) return;
      verticalTouchStartRef.current = { x: t.clientX, y: t.clientY };
    };

    const handleWheel = (e: WheelEvent) => {
      if (e.deltaY < 0) {
        scrollingToLoaderRef.current = false;
      }
    };

    const handleTouchEnd = (e: TouchEvent) => {
      const start = verticalTouchStartRef.current;
      verticalTouchStartRef.current = null;
      const t = e.changedTouches[0];
      if (!start || !t) return;
      const dx = t.clientX - start.x;
      const dy = t.clientY - start.y;
      if (Math.abs(dy) <= 45 || Math.abs(dy) <= Math.abs(dx) * 1.4) return;

      const idx = activeTopicIndexRef.current;
      if (dy > 45 && ((hasFrontRow && idx === INTRO_ROW_INDEX) || (!hasFrontRow && idx === 0))) {
        telemetryQueue.recordGestureError('down');
      } else if (
        dy < -45 &&
        container.scrollTop + container.clientHeight >= container.scrollHeight - 6
      ) {
        telemetryQueue.recordGestureError('up');
      }
    };

    container.addEventListener('scroll', handleScroll, { passive: true });
    container.addEventListener('touchstart', handleTouchStart, { passive: true });
    container.addEventListener('touchend', handleTouchEnd, { passive: true });
    container.addEventListener('wheel', handleWheel, { passive: true });
    return () => {
      container.removeEventListener('scroll', handleScroll);
      container.removeEventListener('touchstart', handleTouchStart);
      container.removeEventListener('touchend', handleTouchEnd);
      container.removeEventListener('wheel', handleWheel);
      clearTimeout(timeoutId);
    };
  }, [topics, showIntroRow, rowOffset, hasFrontRow, initialFactIndexFor]);

  const handleStartExploring = useCallback(() => {
    if (!onboardingCompletedRef.current) {
      onboardingCompletedRef.current = true;
      telemetryQueue.recordOnboardingCompleted('button');
      telemetryQueue.recordIntroDismissed('button');
      onOnboardingCompleteRef.current?.('button');
    }
    scrollToTopic(0);
  }, [scrollToTopic]);

  // Keyboard navigation for vertical movement, horizontal deep dive, and Help shortcuts
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // A contenteditable region reports tagName 'div' — normalize it so the
      // predicate's contenteditable clause can bite (e07s01 AC3).
      const targetEl = e.target as HTMLElement | null;
      const targetTag = targetEl?.isContentEditable
        ? 'contenteditable'
        : (targetEl?.tagName?.toLowerCase() || '');
      // e07s01: one decision for all keys — held keys (repeat), in-flight IME
      // compositions, and editable targets return before every branch: help,
      // deck dispatch, and vertical movement alike.
      if (!shouldHandleDeckNavKey(e, targetTag)) {
        return;
      }

      if (helpOverlayOpenRef.current) {
        if (e.key === 'Escape' || e.key === 'ArrowLeft') {
          e.preventDefault();
          closeHelp();
        }
        return;
      }

      // e07s02: while any other aria-modal overlay holds the focus trap (the
      // Saved drawer, the viewer image modal) the deck stands still — Tab is
      // contained by the trap, and these keys must not swipe the deck out
      // from under it. The help branch above is untouched.
      if (isAnyOverlayTrapped()) return;

      const cfg = getFeedConfig();
      if (e.key === '?' || e.key === 'h' || e.key === 'H') {
        if (cfg.flags.introCadenceAndHelpGesture) {
          e.preventDefault();
          openHelp('keyboard');
          return;
        }
      }

      const container = verticalContainerRef.current;
      const height = container ? (container.clientHeight || window.innerHeight) : 0;
      const childIndex = container && height > 0 ? Math.round(container.scrollTop / height) : 0;
      const isOnLoader = childIndex >= topicsLengthRef.current + rowOffset;

      if (e.key === 'ArrowRight') {
        if (!isOnLoader && activeTopicIndexRef.current >= 0) {
          const activeT = topics[activeTopicIndexRef.current];
          const nav = activeT ? horizontalNavMapRef.current.get(activeT.id) : undefined;
          if (nav) {
            e.preventDefault();
            // e07s03: name the modality so the deck-open record sees the
            // keyboard path (DCR consequence documented at TopicRow's routing).
            nav.next('keyboard');
          }
        }
        return;
      }

      if (e.key === 'ArrowLeft') {
        if (!isOnLoader && activeTopicIndexRef.current >= 0) {
          const activeT = topics[activeTopicIndexRef.current];
          const nav = activeT ? horizontalNavMapRef.current.get(activeT.id) : undefined;
          if (nav) {
            e.preventDefault();
            nav.prev();
          }
        }
        return;
      }

      if (e.key === 'ArrowDown' || e.key === 'j' || e.key === 'J') {
        e.preventDefault();
        if (isOnLoader) return;
        if (activeTopicIndexRef.current === INTRO_ROW_INDEX) {
          handleStartExploring();
        } else {
          scrollToTopic(activeTopicIndexRef.current + 1);
        }
      } else if (e.key === 'ArrowUp' || e.key === 'k' || e.key === 'K') {
        e.preventDefault();
        if (isOnLoader) {
          pendingAutoAdvanceRef.current = false;
          isWaitingForNextTopicRef.current = false;
          setIsWaitingForNextTopic(false);
          if (topicsLengthRef.current > 0) {
            scrollToTopic(topicsLengthRef.current - 1);
          } else if (hasFrontRow) {
            scrollToTopic(-1);
          }
        } else {
          scrollToTopic(activeTopicIndexRef.current - 1);
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [scrollToTopic, handleStartExploring, openHelp, closeHelp, topics, rowOffset, showIntroRow, hasFrontRow]);

  const activeTopic = topics[activeTopicIndex];

  // Indices whose TopicRow mounts real content (see ROW_WINDOW_* above). The
  // auto-advance transition target is kept mounted so the slide-in animation
  // has a live row to animate.
  const mountedRowIndices = useMemo(() => {
    const indices = new Set<number>();
    const center = activeTopicIndex;
    for (let i = center - ROW_WINDOW_BEFORE; i <= center + ROW_WINDOW_AFTER; i += 1) {
      if (i >= 0 && i < topics.length) indices.add(i);
    }
    if (loaderTransition && loaderTransition.targetIndex >= 0 && loaderTransition.targetIndex < topics.length) {
      indices.add(loaderTransition.targetIndex);
    }
    return indices;
  }, [activeTopicIndex, topics.length, loaderTransition]);

  // Record TOPIC_VIEW (§5 analytics) whenever a topic becomes active
  useEffect(() => {
    if (!activeTopic) return;
    if (lastViewedTopicIdRef.current === activeTopic.id) return;
    lastViewedTopicIdRef.current = activeTopic.id;
    const cardId = activeTopic.cardId ?? activeTopic.cards[0]?.id ?? activeTopic.id;
    const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const ttfcMs = !firstTtfcSentRef.current
      ? Math.max(0, Math.round(nowMs - mountTimeRef.current))
      : undefined;
    firstTtfcSentRef.current = true;
    telemetryQueue.recordTopicView(cardId, activeTopic.id, {
      pool: activeTopic.feedPool,
      isResurfaced: activeTopic.isResurfaced,
      ...(ttfcMs !== undefined ? { ttfcMs } : {}),
      ...(isFirstVisit !== undefined ? { isFirstVisit } : {}),
      isFirstTopic: activeTopicIndex === 0,
    });
  }, [activeTopic, activeTopicIndex, isFirstVisit]);

  return (
    <div className="relative w-full h-[100dvh] flex flex-col">
      {/*
        Vertical topic feed (docs/riffle-ux-ui-fixes.md #5): rows stack in
        feed order (intro on top when shown, next topic below), so the
        platform-native gesture mapping is swipe UP = next topic, swipe DOWN =
        previous — matching TikTok / Reels / Shorts. The mapping is configured
        in src/utils/gestureConfig.ts; all instructional copy derives from it.
        (Keyboard keeps standard list semantics: ↓/j = next, ↑/k = previous.)
      */}
      <div
        ref={verticalContainerRef}
        className="flex-1 min-h-0 overflow-y-scroll snap-y snap-mandatory no-scrollbar select-none bg-[#F7F5EE]"
        style={{ WebkitOverflowScrolling: 'touch', overflowAnchor: 'none' }}
      >
        {/* V1 retired shared-link landing (docs/v2/phase_4 task 2) */}
        {retiredLanding && (
          <RetiredLandingCard
            topicTitle={retiredTopicTitle}
            onExplore={() => {
              const todayIdx = topics.findIndex((t) => t.isTodaysTopic);
              scrollToTopic(todayIdx >= 0 ? todayIdx : 0);
            }}
          />
        )}

        {/* Onboarding Intro Card — mounted as Row 0 only when shouldShowIntro is true */}
        {showIntroRow && <IntroCard onStartExploring={handleStartExploring} />}

        {topics.map((topic, idx) => {
          // Outside the mount window: keep the row's slot (height + snap
          // point + child index) without paying for its DOM or media.
          if (!mountedRowIndices.has(idx)) {
            return <TopicRowPlaceholder key={topic.id} />;
          }

          const isLastTopic = idx === topics.length - 1;
          const isTransitionTarget = loaderTransition?.targetIndex === idx;
          const transitionStyle: React.CSSProperties | undefined = isTransitionTarget
            ? {
                transform: loaderTransition.animating
                  ? 'translate3d(0, 0, 0)'
                  : 'translate3d(0, 100%, 0)',
                transition: loaderTransition.animating
                  ? 'transform 340ms cubic-bezier(0.22, 1, 0.36, 1)'
                  : 'none',
                willChange: 'transform',
              }
            : undefined;

          // e02s03: one derivation for what this deck may claim about chapters, so
          // "the supply ran out" cannot be read as coverage of every chapter the article has.
          const footer = chapterFooterState({
            keepReading: keepReadingTopicState?.[topic.id],
            topicChaptersRemaining: topic.chaptersRemaining,
            // Deck truth, not session state: a chapter slide is in the deck only if it
            // was appended. Consumption is what earns the coverage claim (e02s03).
            chaptersConsumed: Boolean(topic.cards?.some(isChapterExtensionCard)),
          });

          return (
            <TopicRow
              key={topic.id}
              topic={topic}
              topicIndex={idx}
              isFirstVisit={isFirstVisit}
              isActiveTopic={idx === activeTopicIndex}
              onScrollNextTopic={() => scrollToTopic(idx + 1)}
              isLoadingNextTopic={isLastTopic && (isLoadingMoreTopics || isWaitingForNextTopic)}
              nextTopic={topics[idx + 1]}
              initialFactIndex={initialFactIndexFor?.(topic.id)}
              factsExhausted={completedFactTopicIds?.has(topic.id) ?? false}
              onRelatedTopicClick={onRelatedTopicClick}
              onActiveFactIndexChange={(topicId, index, total, sourceUrl, cardType) => {
                if (topics[activeTopicIndexRef.current]?.id === topicId) {
                  activeFactIndexRef.current = index;
                  onActiveSummaryChangeRef.current?.(cardType === 'summary');
                  const currentIdx = activeTopicIndexRef.current;
                  const remainingInCurrent = Math.max(0, total - 1 - index);
                  const remainingInLaterTopics = topics
                    .slice(currentIdx + 1)
                    .reduce((sum, t) => sum + Math.max(1, (t.cards?.length || 0) + 1), 0);
                  const totalCardsRemaining = remainingInCurrent + remainingInLaterTopics;

                  if (
                    totalCardsRemaining <= PREFETCH_CARD_THRESHOLD ||
                    currentIdx >= topics.length - PREFETCH_TOPIC_THRESHOLD
                  ) {
                    onLoadMoreTopicsRef.current();
                  }
                }
                onActiveFactIndexChange?.(topicId, index, total, sourceUrl);
              }}
              onMediaReplaced={onMediaReplaced}
              onOpenHelp={openHelp}
              savedTopicIds={savedTopicIds ?? savedCardIds}
              onToggleSave={onToggleSave ?? onSaveToggle}
              // V1 "Dive deeper" (docs/v2/phase_4 task 4)
              hasMoreChapters={footer.hasMoreChapters}
              keepReadingLoading={keepReadingTopicState?.[topic.id]?.loading ?? false}
              keepReadingError={keepReadingTopicState?.[topic.id]?.error}
              onKeepReading={keepReadingForTopic ? () => keepReadingForTopic(topic.id) : undefined}
              keepReadingAdvance={
                jumpSlideTargetRef.current &&
                jumpSlideTargetRef.current.topicId === topic.id &&
                jumpSlideTargetRef.current.nonce === jumpToTopicRequest?.nonce
                  ? jumpSlideTargetRef.current
                  : keepReadingAdvanceTopic && keepReadingAdvanceTopic.topicId === topic.id
                    ? keepReadingAdvanceTopic
                    : undefined
              }
              fullArticleCovered={footer.fullArticleCovered}
              chaptersUnavailable={footer.chaptersUnavailable}
              transitionStyle={transitionStyle}
              onRegisterHorizontalNav={registerHorizontalNav}
            />
          );
        })}

        {/* Terminal slide: the end-of-picks exhaustion surface when the server
            reported an exhausted ACTIVE filter (e12s05), else the LoadingSlide
            (also the boot screen: with an empty feed it is the only row,
            standing in for the hidden warm-start rows). */}
        {feedExhaustion ? (
          <EndOfPicksSlide
            groupsWithCards={feedExhaustion.groupsWithCards}
            selectedGroups={selectedTopicGroups ?? []}
            onAddTopic={onAddTopic ?? (() => {})}
            onEditTopics={onEditTopics ?? (() => {})}
            onShowEverything={onShowEverything ?? (() => {})}
          />
        ) : (
          <LoadingSlide
            readTodayCount={readTodayCount}
            isLoadingMoreTopics={isLoadingMoreTopics}
            isWaitingForNextTopic={isWaitingForNextTopic}
            loadMoreFailed={loadMoreFailed}
            booting={topics.length === 0}
            canRevisitLastTopic={topics.length > 0}
            selectedTopicGroups={selectedTopicGroups}
            servingTopicGroups={servingTopicGroups}
            rankedTopicGroups={rankedTopicGroups}
            onRevisitLastTopic={() => {
              pendingAutoAdvanceRef.current = false;
              isWaitingForNextTopicRef.current = false;
              setIsWaitingForNextTopic(false);
              if (topics.length > 0) {
                scrollToTopic(topics.length - 1);
              } else if (showIntroRow) {
                scrollToTopic(-1);
              }
            }}
            onRetryLoadMoreTopics={() => {
              pendingAutoAdvanceRef.current = true;
              isWaitingForNextTopicRef.current = true;
              setIsWaitingForNextTopic(true);
              if (onRetryLoadMoreTopicsRef.current) {
                onRetryLoadMoreTopicsRef.current();
              } else {
                onLoadMoreTopicsRef.current({ force: true });
              }
            }}
          />
        )}
      </div>

      {/* Outgoing LoadingSlide overlay during upward auto-advance transition */}
      {loaderTransition && (
        <div
          aria-hidden="true"
          className="absolute inset-0 z-40 pointer-events-none"
          style={{
            transform: loaderTransition.animating
              ? 'translate3d(0, -100%, 0)'
              : 'translate3d(0, 0, 0)',
            transition: loaderTransition.animating
              ? 'transform 340ms cubic-bezier(0.22, 1, 0.36, 1)'
              : 'none',
            willChange: 'transform',
          }}
        >
          <LoadingSlide
            readTodayCount={readTodayCount}
            isLoadingMoreTopics={true}
            isWaitingForNextTopic={true}
            canRevisitLastTopic={false}
            completing={true}
            selectedTopicGroups={selectedTopicGroups}
            servingTopicGroups={servingTopicGroups}
            rankedTopicGroups={rankedTopicGroups}
            onRevisitLastTopic={() => {}}
            onRetryLoadMoreTopics={() => {}}
          />
        </div>
      )}

      {/* Full-height on-demand Help overlay (Section 7): slides in from the left */}
      {helpOverlayOpen && (
        <div
          ref={helpOverlayRef}
          role="dialog"
          aria-modal="true"
          aria-label="How Riffle works"
          className="absolute inset-0 z-50 overflow-hidden bg-[#F7F5EE] riffle-motion transition-[transform,opacity] duration-[180ms] ease-[cubic-bezier(0.16,1,0.3,1)]"
          style={{
            transform: helpOverlayEntered ? 'translateX(0)' : 'translateX(-100%)',
            opacity: helpOverlayEntered ? 1 : 0.6,
          }}
          onTouchStart={(e) => {
            const t = e.touches[0];
            if (t) helpTouchStartRef.current = { x: t.clientX, y: t.clientY };
          }}
          onTouchEnd={(e) => {
            const start = helpTouchStartRef.current;
            helpTouchStartRef.current = null;
            const t = e.changedTouches[0];
            if (!start || !t) return;
            const cfg = getFeedConfig();
            const dx = t.clientX - start.x;
            const dy = t.clientY - start.y;
            if (dx < -cfg.helpSwipeMinDx && Math.abs(dx) > Math.abs(dy) * cfg.helpSwipeDominanceRatio) {
              closeHelp();
            }
          }}
          onPointerDown={(e) => {
            if (e.pointerType === 'touch' || e.button !== 0) return;
            if ((e.target as HTMLElement | null)?.closest('button, a')) return;
            helpPointerStartRef.current = { x: e.clientX, y: e.clientY, pointerId: e.pointerId };
          }}
          onPointerUp={(e) => {
            const start = helpPointerStartRef.current;
            helpPointerStartRef.current = null;
            if (!start || e.pointerId !== start.pointerId || e.pointerType === 'touch') return;
            const cfg = getFeedConfig();
            const dx = e.clientX - start.x;
            const dy = e.clientY - start.y;
            if (dx < -cfg.helpSwipeMinDx && Math.abs(dx) > Math.abs(dy) * cfg.helpSwipeDominanceRatio) {
              closeHelp();
            }
          }}
        >
          <IntroCard
            mode="help"
            onStartExploring={closeHelp}
            onCloseHelp={closeHelp}
          />
        </div>
      )}
    </div>
  );
};

/**
 * Empty stand-in for a topic row that is outside the mount window. It must
 * occupy exactly the same box as `<TopicRow>`'s root section so the vertical
 * snap container keeps its scroll height and child-index → row mapping.
 */
const TopicRowPlaceholder: React.FC = () => (
  <section
    aria-hidden="true"
    className="relative w-full h-full max-h-full min-h-full snap-start shrink-0 overflow-hidden bg-[#F7F5EE]"
  />
);

