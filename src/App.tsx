import React, { useState, useCallback, useMemo, useEffect, useRef } from 'react';
import { Bookmark, LibraryBig, X } from 'lucide-react';
import { FeedCard, TopicDirectoryItem, UserSession } from './types';
import { SEED_TOPICS } from './data/seedTopics';
import { fetchRandomHistoricalTopics, fetchDiscoveryTopics, fetchRelatedTopic } from './services/wikipediaService';
import { shuffleDiscoveryFeed } from './services/curationEngine';
import {
  getOrCreateUserSession,
  saveUserSession,
  initDeviceHandshake,
  getDeviceId,
  telemetryQueue,
  markSessionFromShare,
} from './services/telemetryService';
import { fetchRecommendationFeed, fetchSharedTopic, fetchTopicChapters } from './services/feedService';
import type { FeedExhaustion } from './services/feedService';
import {
  onTopicFilterChange,
  loadTopicFilter,
  saveTopicFilter,
  needsTopicOnboarding,
  setTopicOverlayOpen,
  isTopicOverlayOpen,
} from './services/topicPrefs';
import type { TopicFilter } from './services/topicPrefs';
import { fetchServingGroups } from './services/topicCatalog';
import { deriveTelemetryPayload } from './services/topicPickerState';
import {
  upsertSavedMeta,
  removeSavedMeta,
  getSavedMeta,
  isFirstSaveUnseen,
  markFirstSaveSeen,
  loadDeviceSavedIds,
  getAllSavedMeta,
  mirrorBookmarkMutation,
} from './services/bookmarkService';
import { insertTopicBelowCurrent, pushTrail, popTrail } from './utils/trailNav';
import { SavedDrawer } from './components/SavedDrawer';
import { FeedContainer } from './components/FeedContainer';
import { TopicPicker } from './components/TopicPicker';
import type { NarrativeGroup } from './data/curationConfig';
import { FEEDBACK_SYNC_EVENT } from './components/FeedbackButtons';
import {
  loadProgress,
  recordFactIndex,
  recordTopicSeen,
  markTopicShared,
  loadSharedTopicIds,
  categorizeTopicHistory,
  resumeIndexFor,
  loadRecentTopicTitles,
  recordRecentTopicTitle,
  countTopicsReadToday,
  ProgressMap,
} from './services/topicProgress';
import {
  evaluateIntroCadence,
  loadVisitMeta,
  markIntroSeen,
  recordSessionVisitStart,
} from './services/visitMeta';
import {
  popWarmStartTopics,
  topUpFreshCache,
  evictFromFreshCache,
  loadLocalDownvotedCardIds,
  stripSuppressedTopicMedia,
} from './services/freshFeedCache';
import {
  ContextualTip,
  ContextualTipId,
  ContextualTipSessionState,
  loadTipState,
  selectContextualTip,
  recordTipDisplayed,
  dismissContextualTip,
  markHelpGestureUsed,
  markGoDeeperUsed,
  markFeedbackUsed,
  markVerticalSwipeUsed,
  recordTopicViewedForTips,
  recordTopicCompletedForTips,
  recordNextOnlySessionForTips,
} from './services/contextualTips';
import { getFeedConfig, configureFeedConfig, FeedFeatureFlags } from './config/feedConfig';
import { normalizeTopicKey } from './utils/textCleaner';
import { separateByCategory } from './utils/categoryCadence';
import { isDeckComplete, getDeckTakeaways, getDeckReadSeconds } from './utils/topicDeck';
import { chaptersToFeedCards } from './utils/chapterCards';
import { remainingChaptersAfterBatch, type TopicChapterState } from './utils/chapterPromise';
import { initGlobalMediaSuppression, ReplacementMedia } from './services/mediaSuppression';
import { useLayoutMode } from './hooks/useLayoutMode';

/**
 * Parse a shared deep-link from the URL (docs/riffle-improvements.md §4):
 *   `/?t=<cardId>&c=<cardIndex>`
 * `t` is the canonical content id; `c` is an optional card index within the
 * topic deck. No tracking parameters are read or retained.
 */
function parseDeepLink(): { cardId: string | null; cardIndex: number } {
  if (typeof window === 'undefined') return { cardId: null, cardIndex: 0 };
  const params = new URLSearchParams(window.location.search);
  const cardId = params.get('t');
  const c = params.get('c');
  const cardIndex = c ? Math.max(0, parseInt(c, 10) || 0) : 0;
  return { cardId: cardId ? cardId : null, cardIndex };
}

function pickSeedWarmTopics(recentTitles: string[], excludedIds: Set<string>): TopicDirectoryItem[] {
  const recentKeys = new Set(recentTitles.map((t) => normalizeTopicKey(t)).filter(Boolean));
  const unseenSeeds = SEED_TOPICS.filter(
    (t) =>
      !excludedIds.has(t.id) &&
      (!t.cardId || !excludedIds.has(t.cardId)) &&
      !recentKeys.has(normalizeTopicKey(t.displayName)) &&
      !recentKeys.has(normalizeTopicKey(t.slug))
  );
  const candidates =
    unseenSeeds.length >= 2
      ? shuffleDiscoveryFeed(unseenSeeds)
      : [
          ...shuffleDiscoveryFeed(unseenSeeds),
          ...shuffleDiscoveryFeed(
            SEED_TOPICS.filter((t) => !unseenSeeds.includes(t) && !excludedIds.has(t.id))
          ),
        ];
  return candidates.slice(0, 2).map((t) => stripSuppressedTopicMedia(t));
}

/**
 * Boot reveal grace period (V1 audit, Decision 4 follow-up).
 *
 * Warm-start rows are never painted while the first live /api/feed batch is in
 * flight — the reader sees the loading screen instead of a story that is about
 * to be swapped out. If the request hangs past this timeout we un-gate and show
 * the cached rows, so the loading screen can never strand the visitor.
 */
const BOOT_FEED_REVEAL_GRACE_MS = 6000;

/** Stable empty feed for the gated first paint (avoids re-allocating props). */
const NO_TOPICS: TopicDirectoryItem[] = [];
const NO_TOPIC_GROUPS: readonly NarrativeGroup[] = [];

/** e12s04: the onboarding picker always starts from an empty selection —
 *  the prefs key is absent on a true first run (needsTopicOnboarding() pins
 *  this), so there is nothing to pre-populate from. */
const EMPTY_TOPIC_PICKER_FILTER: TopicFilter = { groups: [] };

/** V1 "Dive deeper" (docs/v2/phase_4 task 4): chapters fetched per tap. */
const KEEP_READING_BATCH_SIZE = 2;

export default function App() {
  const { isWide, mode } = useLayoutMode();
  const [userSession, setUserSession] = useState<UserSession>(getOrCreateUserSession);
  const deepLink = useMemo(() => parseDeepLink(), []);

  // Section 2: Evaluate the first-visit-only intro cadence once at startup before recording visit start.
  const [cadence, setCadence] = useState(() =>
    evaluateIntroCadence({
      meta: loadVisitMeta(),
      hasDeepLink: deepLink.cardId !== null,
    })
  );
  // e12s04 (ADR-0013 §5.5): first-run topic picker overlay state.
  const [topicPickerOpen, setTopicPickerOpen] = useState(false);
  const [topicServingGroups, setTopicServingGroups] = useState<NarrativeGroup[] | null>(null);
  // e12s05: topic editor overlay (reuses the e12s04 picker in edit mode), the
  // server's exhaustion fact for the end-of-picks surface, and the live topic
  // filter mirrored from topicPrefs (the Saved drawer "Your topics" section and
  // the end-of-picks quick-add chips read it).
  const [topicEditorOpen, setTopicEditorOpen] = useState(false);
  const [topicEditorInitialFilter, setTopicEditorInitialFilter] =
    useState<TopicFilter>(EMPTY_TOPIC_PICKER_FILTER);
  const [feedExhaustion, setFeedExhaustion] = useState<FeedExhaustion | null>(null);
  const [currentTopicGroups, setCurrentTopicGroups] = useState<readonly NarrativeGroup[]>(
    () => loadTopicFilter()?.groups ?? []
  );
  // The intro row mounts exactly when cadence.shouldShowIntro is true at
  // startup; capture that at mount so the picker opens only if the intro
  // actually showed this session (a deep link never shows it).
  const introShowedThisSessionRef = useRef(cadence.shouldShowIntro);
  const visitRecordedRef = useRef(false);
  // e07s02: the saved-drawer trigger — the drawer's focus-restore target.
  const savedDrawerTriggerRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (visitRecordedRef.current) return;
    visitRecordedRef.current = true;
    recordSessionVisitStart();
  }, []);

  // V1 share-landing loop metric (docs/v2/phase_3 task 4): tag every
  // telemetry event from a session opened on a `/?t=<cardId>` link.
  useEffect(() => {
    if (deepLink.cardId) markSessionFromShare();
  }, [deepLink.cardId]);

  // Sync rollout flags from the server (source of truth) at boot. Client
  // defaults are all OFF; the server's FF_* env vars win. The intro cadence
  // was evaluated during first render with client defaults, so re-evaluate
  // it once the server flags arrive.
  useEffect(() => {
    fetch('/api/flags')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        const flags = d?.flags as Partial<FeedFeatureFlags> | undefined;
        if (!flags) return;
        configureFeedConfig({ flags });
        setCadence(evaluateIntroCadence({
          meta: loadVisitMeta(),
          hasDeepLink: deepLink.cardId !== null,
        }));
      })
      .catch(() => {
        // Server unreachable — stay on client defaults (all OFF).
      });
  }, [deepLink.cardId]);

  // Hydrate global reported-media suppression from the server on boot
  useEffect(() => {
    return initGlobalMediaSuppression();
  }, []);

  // Load the live servable groups catalog on boot so LoadingSlide shows
  // accurate "Coming up" chips before the picker/editor is ever opened.
  useEffect(() => {
    let cancelled = false;
    void fetchServingGroups().then((groups) => {
      if (!cancelled) setTopicServingGroups(groups);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // Deterministic seed per session for stable batch placement (Section 5)
  const batchSeedBase = useMemo(() => `sess_${Date.now()}`, []);
  const batchCounterRef = useRef(0);

  // Topic progress state manager: per-topic deck position + seen/skipped history.
  const [progressMap, setProgressMap] = useState<ProgressMap>(loadProgress);
  const progressMapRef = useRef<ProgressMap>(progressMap);
  useEffect(() => {
    progressMapRef.current = progressMap;
  }, [progressMap]);

  const initialRecentTitles = useMemo(() => loadRecentTopicTitles(), []);

  // Plan Decision 4: Warm-start with up to 2 unseen live topics from local cache,
  // falling back to rotated static seed topics only on cold visit / empty cache.
  const initialWarmTopics = useMemo(() => {
    const cfg = getFeedConfig();
    const downvoted = loadLocalDownvotedCardIds();
    const cached = popWarmStartTopics(cfg.warmStartTopicCount, {
      excludedIds: downvoted,
      excludedTitles: new Set(initialRecentTitles),
      config: cfg,
    });
    if (cached.length >= cfg.warmStartTopicCount) {
      return cached.slice(0, cfg.warmStartTopicCount);
    }
    const excludedForSeeds = new Set<string>([
      ...downvoted,
      ...cached.map((t) => t.id),
      ...cached.map((t) => t.cardId || ''),
    ]);
    const seedFallback = pickSeedWarmTopics(
      [...initialRecentTitles, ...cached.map((t) => t.displayName)],
      excludedForSeeds
    );
    return [...cached, ...seedFallback].slice(0, cfg.warmStartTopicCount);
  }, [initialRecentTitles]);

  const [topics, setTopics] = useState<TopicDirectoryItem[]>(initialWarmTopics);
  const topicsRef = useRef(topics);
  useEffect(() => {
    topicsRef.current = topics;
  }, [topics]);
  // Riffle V1 audit (Decision 1): warm-start placeholders are a fast
  // first-paint convenience. When the first live /api/feed response arrives,
  // untouched placeholders are replaced wholesale so Today's topic / New
  // since your last visit sit at the true top of the feed. `warmStartTouched`
  // flips the moment the visitor swipes into a deck or navigates vertically,
  // after which live results are appended instead of swapped.
  const warmStartIdsRef = useRef<Set<string>>(new Set(initialWarmTopics.map((t) => t.id)));
  const warmStartTouchedRef = useRef(false);
  useEffect(() => {
    warmStartIdsRef.current = new Set(initialWarmTopics.map((t) => t.id));
  }, [initialWarmTopics]);
  // Boot reveal gate: true while the first live /api/feed batch is in flight.
  // The warm-start rows above are held back (the feed renders the loading
  // screen) so slot 0 never visibly swaps under the reader. Deep links are
  // excluded — the shared topic is pinned at slot 0 and already revealed by
  // `deepLinkLoading`.
  const [bootFeedPending, setBootFeedPending] = useState(
    () => deepLink.cardId === null && initialWarmTopics.length > 0
  );
  const [, setActiveTopic] = useState<TopicDirectoryItem>(initialWarmTopics[0]);
  // Current active topic (for related-click telemetry source attribution).
  const activeTopicRef = useRef<TopicDirectoryItem | null>(null);
  const [deepLinkTopicId, setDeepLinkTopicId] = useState<string | null>(null);
  const [deepLinkLoading, setDeepLinkLoading] = useState(deepLink.cardId !== null);
  // V1 retired shared-link landing (docs/v2/phase_4 task 2): the deep-linked
  // topic was archived/unknown — show the landing card instead of 404 or
  // silently re-injecting it into the feed.
  const [retiredLanding, setRetiredLanding] = useState(false);
  const [retiredTopicTitle, setRetiredTopicTitle] = useState<string | null>(null);

  // V1 rabbit-hole trail stack (docs/v2/phase_5 task 1): origin topic ids
  // pushed on every related-link / saved-topic jump; "← Back to feed" pops
  // one and scrolls back to that row (its horizontal position is preserved
  // in the DOM, so the reader lands exactly where they left off).
  const [trail, setTrail] = useState<string[]>([]);
  // Jump command to FeedContainer (related jump / back-to-feed / saved drawer).
  const [jumpRequest, setJumpRequest] = useState<{
    topicId: string;
    resetToFirst?: boolean;
    nonce: number;
  } | null>(null);
  const jumpNonceRef = useRef(0);
  const requestJump = useCallback((topicId: string, resetToFirst = true) => {
    jumpNonceRef.current += 1;
    setJumpRequest({ topicId, resetToFirst, nonce: jumpNonceRef.current });
  }, []);

  // V1 device-only bookmarks (docs/v2/phase_5 tasks 2–3): the Saved drawer,
  // the one-time first-save disclosure, and drawer metadata for saved topics
  // (the session's savedCards list is the optimistic source of truth).
  const [savedDrawerOpen, setSavedDrawerOpen] = useState(false);
  const [isSummaryCardActive, setIsSummaryCardActive] = useState(false);
  const [firstSaveNotice, setFirstSaveNotice] = useState(false);
  const [savedMetaVersion, setSavedMetaVersion] = useState(0);

  // The Saved drawer's list: saved ids (newest-first metadata) — ids without
  // local metadata fall back to a neutral "Saved story" row.
  const savedDrawerEntries = useMemo(() => {
    void savedMetaVersion; // recompute when metadata changes
    const byId = new Map(getAllSavedMeta().map((m) => [m.topicId, m]));
    const ids = [...userSession.savedCards];
    const metaEntries = ids
      .map((id) => byId.get(id))
      .filter((m): m is NonNullable<typeof m> => Boolean(m))
      .map((m) => {
        const live = topics.find((t) => t.id === m.topicId || t.cardId === m.topicId);
        return live
          ? { ...m, title: live.displayName, category: live.category }
          : m;
      })
      .sort((a, b) => b.savedAt - a.savedAt);
    const plain = ids
      .filter((id) => !byId.has(id))
      .map((id) => {
        const live = topics.find((t) => t.id === id || t.cardId === id);
        return live
          ? { topicId: id, title: live.displayName, category: live.category, savedAt: 0 }
          : { topicId: id, title: 'Saved story', category: null, savedAt: 0 };
      });
    return [...metaEntries, ...plain];
  }, [userSession.savedCards, savedMetaVersion, topics]);

  // Auto-dismiss the first-save notice (non-blocking, ~4.5s).
  useEffect(() => {
    if (!firstSaveNotice) return;
    const timer = setTimeout(() => setFirstSaveNotice(false), 4500);
    return () => clearTimeout(timer);
  }, [firstSaveNotice]);

  const [isLoadingMoreTopics, setIsLoadingMoreTopics] = useState(false);
  const [loadMoreFailed, setLoadMoreFailed] = useState(false);

  const [completedFactTopicIds, setCompletedFactTopicIds] = useState<Set<string>>(
    () =>
      new Set([
        ...SEED_TOPICS.map((t) => t.id),
        ...initialWarmTopics.filter((t) => isDeckComplete(t)).map((t) => t.id),
      ])
  );

  // V1 "Dive deeper" (docs/v2/phase_4 task 4): per-topic chapter state.
  //   lastIndex — chapterIndex cursor for the next fetch
  //   hasMore   — the server still holds chapters past this deck
  //   loading   — a chapter fetch is in flight (inline button state)
  //   unavailable — a chapter fetch came back empty: the supply ran out, which
  //                 is NOT the same as the deck having covered every chapter
  const [keepReading, setKeepReading] = useState<Record<string, TopicChapterState>>({});
  const keepReadingRef = useRef(keepReading);
  useEffect(() => {
    keepReadingRef.current = keepReading;
  }, [keepReading]);
  // Whether a deck is chapter-extended is read from the deck itself
  // (isChapterExtensionCard) in FeedContainer. A session Set used to carry this
  // and nothing cleared it, so a refreshed deck could claim coverage of chapter
  // slides it no longer showed (e02s03 review, MEDIUM-3).
  // Advance request: after a chapter batch appends, scroll the horizontal
  // carousel of the target topic to the first new slide.
  const [keepReadingAdvance, setKeepReadingAdvance] = useState<{
    topicId: string;
    cardId: string;
    nonce: number;
  } | null>(null);
  const advanceNonceRef = useRef(0);

  // Contextual tips state (Section 6)
  const [tipState, setTipState] = useState(() => loadTipState());
  const tipStateRef = useRef(tipState);
  useEffect(() => {
    tipStateRef.current = tipState;
  }, [tipState]);

  const tipSessionRef = useRef<ContextualTipSessionState>({
    topicsViewedInSession: 0,
    tipsShownInSession: 0,
    usedNextOnlyInSession: true,
    usedGoDeeperInSession: false,
  });
  const [activeTip, setActiveTip] = useState<ContextualTip | null>(null);
  const completedTopicsWithoutSwipeRef = useRef<Set<string>>(new Set());
  const activeTopicSwipedDeepRef = useRef<Set<string>>(new Set());

  const isFetchingMoreRef = useRef(false);
  const pendingForceRefetchRef = useRef(false);
  const consecutiveEmptyFetchesRef = useRef(0);
  const lastFetchFinishedAtRef = useRef(0);
  const handleLoadMoreTopicsRef = useRef<(options?: { force?: boolean }) => Promise<void>>(async () => {});

  // Card IDs and topic keys tracked locally for recommendation engine deduplication
  const rejectedCardIdsRef = useRef<Set<string>>(new Set());
  const seenCardIdsRef = useRef<Set<string>>(
    new Set(
      initialWarmTopics.flatMap((t) => [t.id, ...(t.cards || []).map((c) => c.id)])
    )
  );
  const seenTopicSlugsRef = useRef<Set<string>>(new Set(initialWarmTopics.map((t) => t.slug)));
  const seenTopicKeysRef = useRef<Set<string>>(
    new Set([
      ...initialWarmTopics.flatMap((t) => [
        normalizeTopicKey(t.displayName),
        normalizeTopicKey(t.slug),
      ]),
      ...initialRecentTitles.map((t) => normalizeTopicKey(t)).filter(Boolean),
    ])
  );
  const seenTitlesRef = useRef<Set<string>>(
    new Set([...initialWarmTopics.map((t) => t.displayName), ...initialRecentTitles])
  );

  const markTopicsSeen = useCallback((newTopics: TopicDirectoryItem[]) => {
    newTopics.forEach((t) => {
      seenTitlesRef.current.add(t.displayName);
      seenTopicKeysRef.current.add(normalizeTopicKey(t.displayName));
      seenTopicKeysRef.current.add(normalizeTopicKey(t.slug));
      seenTopicSlugsRef.current.add(t.slug);
      seenCardIdsRef.current.add(t.id);
      if (t.cards && t.cards.length > 0) {
        t.cards.forEach((c) => {
          if (c.id) seenCardIdsRef.current.add(c.id);
        });
      }
      if (isDeckComplete(t)) {
        setCompletedFactTopicIds((prev) => (prev.has(t.id) ? prev : new Set(prev).add(t.id)));
      }
    });
  }, []);

  const buildFeedExclusionArgs = useCallback(
    (extraSeenIds: string[] = [], extraSeenTitles: string[] = []) => {
      const progress = progressMapRef.current;
      const downvoted = loadLocalDownvotedCardIds();
      const shared = loadSharedTopicIds(progress);
      const saved = new Set(userSession.savedCards);
      const categorized = categorizeTopicHistory({
        progressMap: progress,
        savedCardIds: saved,
        downvotedCardIds: downvoted,
        sharedTopicIds: shared,
      });

      const mergedSeenIds = Array.from(
        new Set([...extraSeenIds, ...categorized.seenIds, ...downvoted, ...rejectedCardIdsRef.current])
      );
      const mergedSeenTitles = Array.from(
        new Set([...extraSeenTitles, ...categorized.seenTitles])
      );

      // Avoid double-listing a resurfaced topic already placed in this session
      const skippedIds = categorized.skippedIds.filter((id) => !seenCardIdsRef.current.has(id));
      const skippedTitles = categorized.skippedTitles.filter(
        (title) => !seenTopicKeysRef.current.has(normalizeTopicKey(title))
      );

      return {
        seenIds: mergedSeenIds,
        seenTitles: mergedSeenTitles,
        skippedIds,
        skippedTitles,
        lastVisitAt: cadence.previousVisitAt,
      };
    },
    [userSession.savedCards, cadence.previousVisitAt]
  );

  // Listen for thumbs-down & share events so cache + resurface exclusion update immediately
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onFeedbackSync = (e: Event) => {
      const detail = (e as CustomEvent<{ cardId: string; vote: 'up' | 'down' | null }>).detail;
      if (!detail?.cardId) return;
      if (detail.vote === 'up' || detail.vote === 'down') {
        setTipState((prev) => markFeedbackUsed(prev));
      }
      if (detail.vote === 'down') {
        evictFromFreshCache(detail.cardId);
        // V1 (docs/v2/phase_3 task 3): a downvoted topic slides out of the
        // current feed immediately — down-weighting, never a public ban.
        setTopics((prev) => {
          if (prev.length <= 1) return prev;
          return prev.filter((t) => (t.cardId || t.id) !== detail.cardId);
        });
      }
    };
    const onTopicShared = (e: Event) => {
      const detail = (e as CustomEvent<{ topicId: string; cardId: string }>).detail;
      if (!detail?.topicId) return;
      setProgressMap((prev) => markTopicShared(prev, detail.topicId));
    };
    window.addEventListener(FEEDBACK_SYNC_EVENT, onFeedbackSync);
    window.addEventListener('riffle:topic-shared', onTopicShared);
    return () => {
      window.removeEventListener(FEEDBACK_SYNC_EVENT, onFeedbackSync);
      window.removeEventListener('riffle:topic-shared', onTopicShared);
    };
  }, []);

  // Rehydrate the device's saved list from the server mirror on load
  // (local cache ∪ server rows — same device, no account).
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const merged = await loadDeviceSavedIds(userSession.savedCards);
      if (cancelled) return;
      setUserSession((prev) => {
        const added = [...merged].filter((id) => !prev.savedCards.includes(id));
        if (added.length === 0) return prev;
        const updated: UserSession = { ...prev, savedCards: [...prev.savedCards, ...added] };
        saveUserSession(updated);
        return updated;
      });
      // loadDeviceSavedIds may have refreshed drawer metadata (titles from
      // the server's joined topic rows) — recompute the drawer list.
      setSavedMetaVersion((v) => v + 1);
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Track next-only sessions on unload for the `swipe_next_topic` contextual tip
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onBeforeUnload = () => {
      if (
        tipSessionRef.current.topicsViewedInSession >= 2 &&
        tipSessionRef.current.usedNextOnlyInSession
      ) {
        recordNextOnlySessionForTips(tipStateRef.current);
      }
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, []);

  // Initialize auto-authentication layer (PRD § 2 & § 3.1), sync bookmarks,
  // and fetch the initial personalized/randomized feed batch.
  useEffect(() => {
    let cancelled = false;
    // Un-gate slot 0 the moment the first live batch settles (batched into the
    // same paint as the `setTopics` below, so loading → story is one transition).
    const revealFeed = () => {
      if (!cancelled) setBootFeedPending(false);
    };
    const revealGrace = setTimeout(revealFeed, BOOT_FEED_REVEAL_GRACE_MS);
    (async () => {
      try {
        try {
          const { deviceId, token } = await initDeviceHandshake();
          if (!cancelled && deviceId) {
            // Bookmark sync is independent of the first feed batch (its
            // exclusions come from local session state), so it runs in the
            // background instead of adding another round trip to the loading
            // screen before slot 0 can paint.
            // GA: bookmarks are a private per-device resource; the server
            // authenticates via the Bearer token, not a query-string deviceId.
            void (async () => {
              const res = await fetch('/api/bookmarks', {
                headers: token ? { Authorization: `Bearer ${token}` } : {},
              });
              if (!cancelled && res.ok) {
                const serverBookmarks: Array<{
                  topicId?: string;
                  topic?: { title?: string | null; category?: string | null } | null;
                }> = await res.json();
                if (Array.isArray(serverBookmarks) && serverBookmarks.length > 0) {
                  const ids = new Set(
                    serverBookmarks.map((b) => b.topicId).filter((id): id is string => Boolean(id)),
                  );
                  setUserSession((prev) => {
                    const missing = [...ids].filter((id) => !prev.savedCards.includes(id));
                    if (missing.length === 0) return prev;
                    const updated = { ...prev, savedCards: [...prev.savedCards, ...missing] };
                    saveUserSession(updated);
                    return updated;
                  });
                  // V1 (docs/v2/phase_5 task 3): the Saved drawer needs a title
                  // per saved topic — record/repair metadata from the server's
                  // joined topic row for every bookmark (empty titles keep the
                  // existing metadata, so rehydrated rows stop showing the
                  // neutral "Saved story" fallback once the title is known).
                  serverBookmarks.forEach((b) => {
                    if (b.topicId) {
                      upsertSavedMeta(b.topicId, b.topic?.title ?? '', b.topic?.category ?? null);
                    }
                  });
                  setSavedMetaVersion((v) => v + 1);
                }
              }
            })().catch((err) =>
              console.warn('Bookmark sync initialization notice:', err)
            );
          }
        } catch (err) {
          console.warn('Auto-auth handshake initialization notice:', err);
        }

        if (cancelled) return;

        // Deep link (docs/riffle-improvements.md §4)
        if (deepLink.cardId) {
          const shared = await fetchSharedTopic(deepLink.cardId);
          if (cancelled) return;
          if (shared.kind === 'topic') {
            const t = shared.topic;
            markTopicsSeen([t]);
            setTopics((prev) => [t, ...prev.filter((p) => p.id !== t.id)]);
            setActiveTopic(t);
            activeTopicRef.current = t;
            setDeepLinkTopicId(t.id);
            if (isDeckComplete(t)) {
              setCompletedFactTopicIds((prev) =>
                prev.has(t.id) ? prev : new Set(prev).add(t.id)
              );
            }
          } else {
            // V1 (docs/v2/phase_4 task 2): retired or unknown id → the
            // landing card with the title from the archive when known; the
            // archived card is never auto-injected into the feed.
            setRetiredLanding(true);
            setRetiredTopicTitle(shared.kind === 'retired' ? shared.title : null);
          }
          setDeepLinkLoading(false);
        }

        const excl = buildFeedExclusionArgs(
          Array.from(seenCardIdsRef.current),
          Array.from(seenTitlesRef.current)
        );
        const seed = `${batchSeedBase}_init`;
        let { topics: feedTopics } = await fetchRecommendationFeed(
          excl.seenIds,
          10,
          'automatic',
          excl.seenTitles,
          {
            skippedIds: excl.skippedIds,
            skippedTitles: excl.skippedTitles,
            lastVisitAt: excl.lastVisitAt,
            batchSeed: seed,
            // V1 shared-link landing (docs/v2/phase_3 task 2): pin the shared
            // topic at slot 0, Today's Topic at slot 1.
            sharedTopicId: deepLink.cardId ?? undefined,
          }
        );
        if (cancelled) return;

        // If cross-session recent history filtered out the entire pool, retry
        // deduplicating only against topics currently in this session's feed + downvotes.
        if (feedTopics.length === 0 && initialRecentTitles.length > 0) {
          const sessionOnlyTitles = initialWarmTopics.map((t) => t.displayName);
          const downvoted = Array.from(loadLocalDownvotedCardIds());
          const retry = await fetchRecommendationFeed(
            Array.from(new Set([...seenCardIdsRef.current, ...downvoted])),
            10,
            'automatic',
            sessionOnlyTitles,
            {
              skippedIds: excl.skippedIds,
              skippedTitles: excl.skippedTitles,
              lastVisitAt: excl.lastVisitAt,
              batchSeed: `${seed}_retry`,
              sharedTopicId: deepLink.cardId ?? undefined,
            }
          );
          if (cancelled) return;
          feedTopics = retry.topics;
          seenTopicKeysRef.current = new Set(
            initialWarmTopics.flatMap((t) => [
              normalizeTopicKey(t.displayName),
              normalizeTopicKey(t.slug),
            ])
          );
          seenTitlesRef.current = new Set(sessionOnlyTitles);
        }

        let addedInitialCount = 0;
        if (feedTopics.length > 0) {
          const unseen = feedTopics.filter((t) => {
            const key = normalizeTopicKey(t.displayName);
            const slugKey = normalizeTopicKey(t.slug);
            return !seenTopicKeysRef.current.has(key) && !seenTopicKeysRef.current.has(slugKey);
          });

          if (unseen.length > 0) {
            addedInitialCount = unseen.length;
            // Cache unseen non-resurfaced live topics so the next visit warm-starts instantly
            topUpFreshCache(unseen, {
              excludedIds: new Set(initialWarmTopics.map((t) => t.id)),
              excludedTitles: new Set(initialWarmTopics.map((t) => t.displayName)),
            });
            markTopicsSeen(unseen);
            setTopics((prev) => {
              if (warmStartTouchedRef.current) return [...prev, ...unseen];
              // Clean placeholder swap: drop the untouched warm-start rows and
              // let the live ranked ordering win (shared deep-link, if any,
              // stays pinned at slot 0 ahead of the live batch).
              const kept = prev.filter((t) => !warmStartIdsRef.current.has(t.id));
              return [...kept, ...unseen];
            });
          }
        }

        // If the server pool had fewer than 4 topics (e.g. fresh deploy or a
        // returning user who exhausted the pool), proactively start resolving
        // 1-3 live topics in the background right away rather than waiting for
        // the user to hit the loading screen. Hidden/undelivered warm-start rows
        // don't count — the reader can only reach the live batch.
        const visibleWarmRows = warmStartTouchedRef.current ? initialWarmTopics.length : 0;
        if (!cancelled && addedInitialCount + visibleWarmRows < 4) {
          void handleLoadMoreTopicsRef.current();
        }
        revealFeed();
      } catch (err) {
        console.warn('Initial recommendation feed prefetch notice:', err);
        setDeepLinkLoading(false);
        revealFeed();
      }
    })();
    return () => {
      cancelled = true;
      clearTimeout(revealGrace);
    };
  }, [markTopicsSeen, deepLink.cardId, initialRecentTitles, initialWarmTopics, buildFeedExclusionArgs, batchSeedBase]);

  const savedCardIds = useMemo(() => new Set(userSession.savedCards), [userSession.savedCards]);
  const readTodayCount = useMemo(() => countTopicsReadToday(progressMap), [progressMap]);

  const handleSaveToggle = useCallback((cardId: string) => {
    setUserSession((prev) => {
      const isSaving = !prev.savedCards.includes(cardId);
      const nextSaved = isSaving
        ? [...prev.savedCards, cardId]
        : prev.savedCards.filter((id) => id !== cardId);

      const updated: UserSession = {
        ...prev,
        savedCards: nextSaved,
      };
      saveUserSession(updated);

      if (isSaving) {
        telemetryQueue.recordTopicSave(cardId);
        // GA: server derives deviceId from the Bearer token — the body carries
        // only the topic. Audit Fix #5: mirrorBookmarkMutation orders the
        // handshake before this write (and retries a 401 once) instead of
        // firing unauthenticated and losing the mirror in silence.
        void mirrorBookmarkMutation('POST', cardId);
      } else {
        // V1 (docs/v2/phase_5 task 2): un-saving mirrors to the server too.
        void mirrorBookmarkMutation('DELETE', cardId);
      }

      return updated;
    });

    // V1 (docs/v2/phase_5 task 2): drawer metadata + one-time first-save
    // disclosure. Runs outside the state updater (updaters must stay pure).
    const nowSaving = !savedCardIds.has(cardId);
    if (nowSaving) {
      // Title from the feed when the topic is loaded, otherwise keep the
      // drawer's recorded metadata (or the neutral fallback row).
      const topic = topicsRef.current.find((t) => t.cardId === cardId || t.id === cardId);
      const existing = getSavedMeta(cardId);
      upsertSavedMeta(
        cardId,
        topic?.displayName || existing?.title || '',
        topic?.category ?? existing?.category ?? null
      );
      if (isFirstSaveUnseen()) {
        markFirstSaveSeen();
        setFirstSaveNotice(true);
      }
    } else {
      removeSavedMeta(cardId);
    }
    setSavedMetaVersion((v) => v + 1);
  }, [savedCardIds]);

  const handleLoadMoreTopics = useCallback(async (options?: { force?: boolean }) => {
    const force = Boolean(options?.force);
    // e12s04 (ADR-0013 D10): while the topic overlay is open, no feed path
    // may run. fetchRecommendationFeed checks isTopicOverlayOpen() itself,
    // but the discovery / random top-up below calls Wikipedia directly —
    // letting it run behind the overlay would pollute the seen-set with
    // unfiltered topics.
    if (getFeedConfig().flags.topicOnboarding && isTopicOverlayOpen()) return;
    if (isFetchingMoreRef.current) {
      if (force) {
        pendingForceRefetchRef.current = true;
        setLoadMoreFailed(false);
        setIsLoadingMoreTopics(true);
      }
      return;
    }
    if (
      !force &&
      consecutiveEmptyFetchesRef.current > 0 &&
      Date.now() - lastFetchFinishedAtRef.current < 4000
    ) {
      return;
    }

    isFetchingMoreRef.current = true;
    setLoadMoreFailed(false);
    setIsLoadingMoreTopics(true);

    // Safety net: the discovery fallback does client-side Wikipedia calls. Even
    // with per-call timeouts (wikimediaFetch), a degraded Wikipedia can make the
    // loop slow. Force the foreground loading state to clear after a bounded time
    // so the user is never stranded on the loading screen; any topics that did
    // arrive (via onBatch) are already rendered.
    const loadingSafetyTimer = setTimeout(() => setIsLoadingMoreTopics(false), 25000);

    const TARGET_BATCH_SIZE = 6;
    const CHUNK_SIZE = 2;
    let acceptedTotal = 0;

    // Section 5 category cadence: track the feed's current tail category so
    // (a) the server's variety guard (virtual prefix) never opens the batch
    // with the same category as the feed's tail, and (b) the client can keep
    // the discovery / random top-up topics in different categories from each
    // other and from the tail. `tailCategory` evolves as topics are appended.
    const tailTopics = topicsRef.current.slice(-3);
    const tailCategories = tailTopics.map((t) => t.category).filter(Boolean);
    let tailCategory = tailTopics[tailTopics.length - 1]?.category ?? '';

    const acceptAndAppend = (candidates: TopicDirectoryItem[]): number => {
      const accepted: TopicDirectoryItem[] = [];
      for (const t of candidates) {
        const key = normalizeTopicKey(t.displayName);
        const slugKey = normalizeTopicKey(t.slug);
        if (
          !key ||
          seenTopicKeysRef.current.has(key) ||
          (slugKey && seenTopicKeysRef.current.has(slugKey))
        ) {
          continue;
        }
        accepted.push(t);
      }

      if (accepted.length === 0) return 0;

      // Reorder so no two adjacent topics share a category, given the feed's
      // current tail. The server already separates its own batch; this is the
      // client-side guarantee for the discovery / random top-up topics (and a
      // harmless no-op when the server batch is already separated).
      const separated = separateByCategory(accepted, tailCategory, (t) => t.category);
      const last = separated[separated.length - 1];
      if (last) tailCategory = last.category;

      topUpFreshCache(separated, {
        excludedIds: seenCardIdsRef.current,
        excludedTitles: seenTitlesRef.current,
      });
      markTopicsSeen(separated);
      setTopics((prev) => [...prev, ...separated]);
      acceptedTotal += separated.length;

      // Clear foreground loading state as soon as the first 1-3 topics arrive;
      // remaining topics continue loading in the background.
      setLoadMoreFailed(false);
      setIsLoadingMoreTopics(false);
      return separated.length;
    };

    try {
      const excl = buildFeedExclusionArgs(
        Array.from(seenCardIdsRef.current),
        Array.from(seenTitlesRef.current)
      );
      batchCounterRef.current += 1;
      const seed = `${batchSeedBase}_page_${batchCounterRef.current}`;

      // 1. Primary: fast in-memory server recommendation feed pool
      const { topics: newFeedTopics, rawCards, exhaustion } = await fetchRecommendationFeed(
        excl.seenIds,
        TARGET_BATCH_SIZE,
        'automatic',
        excl.seenTitles,
        {
          skippedIds: excl.skippedIds,
          skippedTitles: excl.skippedTitles,
          lastVisitAt: excl.lastVisitAt,
          batchSeed: seed,
          tailCategories,
        }
      );
      if (rawCards.length > 0) {
        const survivingIds = new Set(newFeedTopics.map((t) => t.cardId || t.id));
        for (const rc of rawCards) {
          if (!survivingIds.has(rc.id)) {
            rejectedCardIdsRef.current.add(rc.id);
          }
        }
      }
      acceptAndAppend(newFeedTopics);

      // e12s05 (ADR-0013 §5.7): capture the server's exhaustion fact (present
      // only when an ACTIVE filter served nothing) so the terminal slide becomes
      // the end-of-picks surface instead of a bare spinner. Gated on the flag —
      // flag OFF never sets it (zero behavior change); any served batch
      // (acceptedTotal > 0) clears a prior exhaustion.
      setFeedExhaustion(
        getFeedConfig().flags.topicOnboarding && exhaustion && acceptedTotal === 0
          ? exhaustion
          : null
      );

      // e12s04 (ADR-0013 §5.4): with an ACTIVE topic filter the discovery /
      // random top-up below (client-side Wikipedia calls, no narrativeGroup
      // metadata) would add unfiltered topics to a filtered feed. Skip both
      // while a filter is persisted; the filtered server batch is the feed
      // until e12s05's end-of-picks surface owns the exhausted state.
      const persistedFilter = getFeedConfig().flags.topicOnboarding
        ? loadTopicFilter()
        : null;
      const topicFilterActive = Boolean(
        persistedFilter && persistedFilter.groups.length > 0
      );

      // 2. Top up from live Wikipedia discovery categories in 1-3 topic chunks:
      //    each chunk resolves its media and renders immediately while the next
      //    chunk loads in the background.
      if (!topicFilterActive && acceptedTotal < TARGET_BATCH_SIZE) {
        const needed = TARGET_BATCH_SIZE - acceptedTotal;
        await fetchDiscoveryTopics(needed, new Set(seenTopicKeysRef.current), {
          chunkSize: CHUNK_SIZE,
          onBatch: (chunk) => {
            acceptAndAppend(chunk);
          },
        });
      }

      // 3. Secondary top up from random historical Wikipedia topics if still short
      if (!topicFilterActive && acceptedTotal < TARGET_BATCH_SIZE) {
        const needed = TARGET_BATCH_SIZE - acceptedTotal;
        await fetchRandomHistoricalTopics(needed, new Set(seenTopicKeysRef.current), {
          chunkSize: CHUNK_SIZE,
          onBatch: (chunk) => {
            acceptAndAppend(chunk);
          },
        });
      }

      if (acceptedTotal > 0) {
        consecutiveEmptyFetchesRef.current = 0;
      } else {
        consecutiveEmptyFetchesRef.current += 1;
      }
    } catch (err) {
      console.warn('Error loading more recommended topics:', err);
      consecutiveEmptyFetchesRef.current += 1;
    } finally {
      clearTimeout(loadingSafetyTimer);
      lastFetchFinishedAtRef.current = Date.now();
      isFetchingMoreRef.current = false;
      if (pendingForceRefetchRef.current) {
        pendingForceRefetchRef.current = false;
        void handleLoadMoreTopicsRef.current({ force: true });
      } else {
        if (acceptedTotal === 0) {
          setLoadMoreFailed(true);
        }
        setIsLoadingMoreTopics(false);
      }
    }
  }, [markTopicsSeen, buildFeedExclusionArgs, batchSeedBase]);

  useEffect(() => {
    handleLoadMoreTopicsRef.current = handleLoadMoreTopics;
  }, [handleLoadMoreTopics]);

  // ADR-0013 §5.4 / plan §5.4: when topic prefs are saved (picker CONTINUE/SKIP,
  // editor APPLY), feedService has already aborted any in-flight request; kick a
  // fresh batch through the existing load path so the feed refetches under the
  // new filter. The flag is checked at call time (flags sync from the server
  // after boot); flag OFF is a no-op — zero behavior change. If a batch load is
  // already in flight, the force call defers to it (existing isFetchingMore
  // guard); the next load picks up the new filter (fetchRecommendationFeed
  // reads prefs per request). Feed-clearing / immediate-refetch UX on filter
  // change belongs to e12s04/e12s05; this is the minimal refetch trigger only.
  useEffect(() => {
    return onTopicFilterChange(() => {
      if (!getFeedConfig().flags.topicOnboarding) return;
      // e12s05: mirror the persisted filter into state so the Saved drawer's
      // "Your topics" section and the end-of-picks quick-add chips stay live.
      setCurrentTopicGroups(loadTopicFilter()?.groups ?? []);
      void handleLoadMoreTopicsRef.current({ force: true });
    });
  }, []);

  // The only path that extends a topic's deck is the explicit "Dive deeper" /
  // Keep reading tap on the Key Takeaways card (handleKeepReading below).
  // Scrolling through the deck never appends cards; the base deck stays
  // capped at topicDeck.MAX_FACT_CARDS.

  // V1 "Dive deeper" (docs/v2/phase_4 task 4): fetch the next batch of
  // ingested chapters for a topic, append them ahead of the End-of-Deck
  // summary card (append-only — existing slides keep identity), and advance
  // the horizontal carousel to the first new slide. When the server reports
  // no chapters remain, the deck is finished (the summary card confirms the
  // full article is covered).
  const handleKeepReading = useCallback(
    async (topicId: string) => {
      const st = keepReadingRef.current[topicId];
      if (st?.loading || (st && !st.hasMore)) return;
      const targetTopic = topicsRef.current.find((t) => t.id === topicId);
      if (!targetTopic) return;
      const lastIndex = st?.lastIndex ?? -1;
      const canonicalTopicId =
        targetTopic.cardId || (topicId.startsWith('topic_') ? topicId.slice('topic_'.length) : topicId);

      setKeepReading((prev) => ({
        ...prev,
        [topicId]: { lastIndex, hasMore: true, loading: true, error: undefined },
      }));

      try {
        const data = await fetchTopicChapters(canonicalTopicId, lastIndex, KEEP_READING_BATCH_SIZE);
        if (!data) {
          // Transient network/server failure — keep hasMore true so the reader can retry.
          setKeepReading((prev) => ({
            ...prev,
            [topicId]: {
              lastIndex,
              hasMore: true,
              loading: false,
              error: 'Could not load next chapter. Tap to retry.',
            },
          }));
          return;
        }
        const fetched = data.chapters ?? [];
        if (fetched.length === 0) {
          // Nothing was served. The deck is retired (there is no further chapter
          // to offer), but the reader is not credited with depth and the deck may
          // not claim coverage: on this path the client observed zero chapters.
          // `{ chapters, hasMore }` is all the route returns (server.ts:1227), so
          // coverage is unknowable here.
          setKeepReading((prev) => ({
            ...prev,
            [topicId]: { lastIndex, hasMore: false, loading: false, error: undefined, unavailable: true },
          }));
          setCompletedFactTopicIds((prev) => new Set(prev).add(topicId));
          return;
        }

        const newLastIndex = Math.max(lastIndex, ...fetched.map((c) => c.chapterIndex));
        const newCards = chaptersToFeedCards(
          fetched,
          topicId,
          targetTopic.displayName,
          targetTopic.cards[0]?.sourceUrl || ''
        );
        const firstNewCardId = newCards[0]?.id;
        const hasMore = Boolean(data.hasMore);

        // Every passage in the batch was blank, so the reader was served nothing they
        // can read. Same honesty case as an empty response: no depth credit (e02s01)
        // and no coverage claim (e02s03). The cursor still advances, or the next dive
        // would refetch these rows forever.
        if (newCards.length === 0) {
          setKeepReading((prev) => ({
            ...prev,
            [topicId]: {
              lastIndex: newLastIndex,
              hasMore,
              loading: false,
              error: undefined,
              unavailable: !hasMore,
            },
          }));
          if (!hasMore) {
            setCompletedFactTopicIds((prev) => new Set(prev).add(topicId));
          }
          return;
        }

        setTopics((prev) =>
          prev.map((t) => {
            if (t.id !== topicId) return t;
            const existingIds = new Set(t.cards.map((c) => c.id));
            const unique = newCards.filter((c) => !existingIds.has(c.id));
            if (unique.length === 0) return t;
            const cards = [...t.cards, ...unique];
            return {
              ...t,
              cards,
              declaredCardCount: cards.length + 1,
              takeaways: getDeckTakeaways({ cards, featuredQuote: t.featuredQuote }),
              estimatedReadSeconds: getDeckReadSeconds({ cards, featuredQuote: t.featuredQuote }),
              chaptersRemaining: remainingChaptersAfterBatch(t.chaptersRemaining, fetched.length, hasMore),
            };
          })
        );

        setKeepReading((prev) => ({
          ...prev,
          [topicId]: { lastIndex: newLastIndex, hasMore, loading: false, error: undefined, unavailable: false },
        }));

        // Article fully covered → the deck is complete (stops the legacy
        // resurfacing reservation + marks completion semantics).
        if (!hasMore) {
          setCompletedFactTopicIds((prev) => new Set(prev).add(topicId));
        }

        if (firstNewCardId) {
          advanceNonceRef.current += 1;
          setKeepReadingAdvance({ topicId, cardId: firstNewCardId, nonce: advanceNonceRef.current });
        }

        // e02s01: this tap is the moment the north-star DCR measures. It is credited
        // here — after the chapters were fetched and appended — so none of the four
        // paths above (in-flight double tap, failed fetch, zero-chapter response, batch
        // with no readable passage) can emit it. TopicRow used to emit this on the first carousel swipe, which
        // counted a swipe past the hook as depth.
        // story: e02s01 — the depth conversion is credited here, after chapters landed.
        telemetryQueue.recordGoDeeperOpen({
          cardId: firstNewCardId ?? targetTopic.cards[0]?.id ?? canonicalTopicId,
          topicId: canonicalTopicId,
          pool: targetTopic.feedPool,
          isResurfaced: targetTopic.isResurfaced,
        });
      } finally {
        setKeepReading((prev) => {
          const cur = prev[topicId];
          return cur ? { ...prev, [topicId]: { ...cur, loading: false } } : prev;
        });
      }
    },
    []
  );

  // Deck progress reporting (v2 §4.2 + Section 6 tip signals)
  const handleFactIndexChange = useCallback(
    (topicId: string, index: number, total: number) => {
      const targetTopic = topics.find((t) => t.id === topicId);
      setProgressMap((prev) =>
        recordFactIndex(prev, topicId, index, total, {
          cardId: targetTopic?.cardId,
          title: targetTopic?.displayName,
        })
      );

      if (index > 0) {
        warmStartTouchedRef.current = true;
        activeTopicSwipedDeepRef.current.add(topicId);
        tipSessionRef.current.usedGoDeeperInSession = true;
        setActiveTip(null);
        setTipState((prev) => markGoDeeperUsed(prev));
      }

      if (total > 1 && index >= total - 1 && !completedTopicsWithoutSwipeRef.current.has(topicId)) {
        completedTopicsWithoutSwipeRef.current.add(topicId);
        if (!activeTopicSwipedDeepRef.current.has(topicId)) {
          setTipState((prev) => recordTopicCompletedForTips(prev));
        }
      }
    },
    [topics]
  );

  // V1 rabbit hole (docs/v2/phase_5 task 1): a topic the reader is being
  // jumped into (related link / saved drawer) starts fresh on Slide 0 — the
  // mount-time resume index for those rows is forced to 0.
  const jumpFreshTopicIdRef = useRef<string | null>(null);

  const handleFactIndexFor = useCallback(
    (topicId: string) => {
      if (topicId === jumpFreshTopicIdRef.current) return 0;
      if (deepLinkTopicId && topicId === deepLinkTopicId) return deepLink.cardIndex;
      return resumeIndexFor(topicId, progressMap);
    },
    [deepLinkTopicId, deepLink, progressMap]
  );

  /**
   * V1 rabbit-hole descent (docs/v2/phase_5 task 1): resolve the target
   * (server-resolved id first, title fallback otherwise), then EITHER jump to
   * the row if the topic is already in the feed OR insert it immediately
   * below the reader's current row — and in both cases push the origin onto
   * the trail stack and snap-scroll straight to Slide 0 of the target.
   */
  const descendIntoTopic = useCallback(
    (origin: TopicDirectoryItem | null, target: TopicDirectoryItem) => {
      setTopics((prev) => {
        const result = insertTopicBelowCurrent(
          prev,
          origin?.id ?? null,
          target
        );
        if (!result.alreadyPresent) {
          jumpFreshTopicIdRef.current = target.id;
        }
        return result.topics;
      });
      setTrail((prev) => pushTrail(prev, origin?.id ?? null));
      requestJump(target.id, true);
    },
    [requestJump]
  );

  const handleRelatedTopicClick = useCallback(
    async (title: string, relatedId?: string) => {
      // V1 funnel (docs/v2/phase_3 task 4): related-topic trail click.
      const src = activeTopicRef.current;
      if (src) {
        telemetryQueue.recordRelatedTopicClick(src.cardId || src.id, src.id, {
          relatedTitle: title,
          ...(relatedId ? { relatedId } : {}),
        });
      }

      let related: TopicDirectoryItem | null = null;
      if (relatedId) {
        // Server-resolved related link (docs/v2/phase_5 task 1): fetch by id —
        // resolves both live pool and permanent-archive topics.
        const shared = await fetchSharedTopic(relatedId);
        if (shared && shared.kind === "topic") related = shared.topic;
      }
      if (!related) related = await fetchRelatedTopic(title);
      if (!related) return;
      descendIntoTopic(src, related);
    },
    [descendIntoTopic]
  );

  /** V1 "← Back to feed" (docs/v2/phase_5 task 1): pop the trail and return. */
  const handleBackToFeed = useCallback(() => {
    setTrail((prev) => {
      const { trail: next, popped } = popTrail(prev);
      if (popped) requestJump(popped, false);
      return next;
    });
  }, [requestJump]);

  /**
   * V1 Saved drawer tap (docs/v2/phase_5 task 3): close the drawer and jump
   * into that topic in the reader (inserting it below the current row when it
   * is not loaded) — with "← Back to feed" available to return.
   */
  const handleJumpToSavedTopic = useCallback(
    async (topicId: string, title: string) => {
      setSavedDrawerOpen(false);
      let target: TopicDirectoryItem | null = topicsRef.current.find((t) => t.id === topicId || t.cardId === topicId) ?? null;
      if (!target) {
        const shared = await fetchSharedTopic(topicId);
        if (shared.kind === 'retired') {
          // Same as a shared deep link to a retired id: the story can't be
          // opened — land on the retired card (named from the archive when
          // known) instead of doing nothing.
          setRetiredLanding(true);
          setRetiredTopicTitle(shared.title);
          return;
        }
        if (shared.kind === 'topic') target = shared.topic;
      }
      if (!target) target = await fetchRelatedTopic(title);
      if (!target) {
        // The story is gone (unknown id, no Wikipedia fallback) — drop the
        // dead bookmark so the row stops appearing in the drawer. Guarded by
        // navigator.onLine so an offline miss never deletes a live bookmark.
        if (typeof navigator === 'undefined' || navigator.onLine) {
          setUserSession((prev) => {
            if (!prev.savedCards.includes(topicId)) return prev;
            const updated: UserSession = {
              ...prev,
              savedCards: prev.savedCards.filter((id) => id !== topicId),
            };
            saveUserSession(updated);
            return updated;
          });
          removeSavedMeta(topicId);
          setSavedMetaVersion((v) => v + 1);
          // Audit Fix #5: same ordered mirror as the save toggle (handshake
          // first, one 401 retry, warn if it still fails).
          void mirrorBookmarkMutation('DELETE', topicId);
        }
        return;
      }
      descendIntoTopic(activeTopicRef.current, target);
    },
    [descendIntoTopic]
  );
  const handleActiveTopicChange = useCallback(
    (topic: TopicDirectoryItem) => {
      setActiveTopic(topic);
      activeTopicRef.current = topic;
      recordRecentTopicTitle(topic.displayName);
      evictFromFreshCache(topic.cardId || topic.id);

      setProgressMap((prev) =>
        recordTopicSeen(prev, {
          topicId: topic.id,
          cardId: topic.cardId,
          title: topic.displayName,
          isResurfaced: topic.isResurfaced,
        })
      );

      tipSessionRef.current.topicsViewedInSession += 1;
      const updatedTipState = recordTopicViewedForTips(tipStateRef.current);
      tipStateRef.current = updatedTipState;
      setTipState(updatedTipState);

      const candidateTip = selectContextualTip({
        state: updatedTipState,
        session: tipSessionRef.current,
        isRepeatVisit: cadence.isRepeatVisit,
        repeatVisitCount: cadence.repeatVisitCount,
        activeSlideIndex: 0,
      });

      if (candidateTip) {
        tipSessionRef.current.tipsShownInSession += 1;
        const displayedState = recordTipDisplayed(updatedTipState, candidateTip.id);
        tipStateRef.current = displayedState;
        setTipState(displayedState);
        setActiveTip(candidateTip);
        telemetryQueue.recordTipShown(candidateTip.id);
      } else {
        setActiveTip(null);
      }
    },
    [cadence.isRepeatVisit, cadence.repeatVisitCount]
  );

  const handleOnboardingComplete = useCallback(() => {
    markIntroSeen();
    // e12s04 (ADR-0013 §5.5): the picker follows the Row-0 intro on a true
    // first run only — the intro actually showed this session AND the prefs
    // key is still absent (needsTopicOnboarding). Repeat visitors and deep
    // links (no intro) never see it; the picker never re-prompts.
    if (!introShowedThisSessionRef.current || !needsTopicOnboarding()) return;
    // D10: the suppression window opens BEFORE the picker can trigger any
    // fetch — feedService checks isTopicOverlayOpen() at call time.
    setTopicOverlayOpen(true);
    setTopicPickerOpen(true);
    telemetryQueue.recordTopicPickerShown('onboarding');
    // D11: data-driven grid — only groups the serving set can deliver are
    // offered; fail open to the full taxonomy on error/empty (decision D-b).
    void fetchServingGroups().then((groups) => setTopicServingGroups(groups));
  }, []);

  const handleTopicPickerDone = useCallback((filter: TopicFilter) => {
    // e12s04 D-f: clear the visible feed so pre-filter cards never linger
    // under the post-filter refetch (the subscription above force-refetches
    // on save). Lift the D10 suppression BEFORE saving so the subscription's
    // fetch is not suppressed.
    setTopics([]);
    setTopicOverlayOpen(false);
    saveTopicFilter(filter);
    telemetryQueue.recordTopicsSaved({
      ...deriveTelemetryPayload(filter),
      source: 'onboarding',
    });
    setTopicPickerOpen(false);
  }, []);

  // ── e12s05: topic editor + end-of-picks broadening ──────────────────────
  // The editor reuses the e12s04 picker in `edit` mode. Every persisting exit
  // goes through saveTopicFilter, which fires onTopicFilterChange → the
  // subscription mirrors the new filter into state and force-refetches the feed
  // under it. D10 suppression (setTopicOverlayOpen) brackets the editor only.

  const handleOpenTopicEditor = useCallback(() => {
    // Prefill with the CURRENT persisted filter — the picker re-initialises from
    // `initialFilter` on each open transition. Lift D10 BEFORE the picker can
    // trigger any fetch; refresh the serving catalog (fail-open on error/empty).
    setTopicEditorInitialFilter(loadTopicFilter() ?? EMPTY_TOPIC_PICKER_FILTER);
    setTopicOverlayOpen(true);
    setTopicEditorOpen(true);
    // ADR-0013's "FEED_PREFS_OPENED" moment — carried by TOPIC_PICKER_SHOWN
    // source 'editor' (the e12s04 source union), not a separate event name.
    telemetryQueue.recordTopicPickerShown('editor');
    void fetchServingGroups().then((groups) => setTopicServingGroups(groups));
  }, []);

  const handleTopicEditorDone = useCallback((filter: TopicFilter) => {
    // APPLY: clear the visible feed so pre-filter cards never linger under the
    // post-filter refetch; lift D10 BEFORE saving so the subscription's fetch is
    // not suppressed; persist and record the funnel with source 'editor'.
    setTopics([]);
    setFeedExhaustion(null);
    setTopicOverlayOpen(false);
    saveTopicFilter(filter);
    telemetryQueue.recordTopicsSaved({
      ...deriveTelemetryPayload(filter),
      source: 'editor',
    });
    setTopicEditorOpen(false);
  }, []);

  const handleTopicEditorCancel = useCallback(() => {
    // CANCEL: discard the live selection and lift D10 — no persist, no refetch.
    setTopicEditorOpen(false);
    setTopicOverlayOpen(false);
  }, []);

  const handleAddTopic = useCallback((group: NarrativeGroup) => {
    // End-of-picks quick-add: append one group to the current filter, preserving
    // any existing refined sub-topic picks (the added group defaults to all of
    // its categories). Dismiss the exhaustion surface immediately; the
    // subscription refetches under the widened filter.
    const existing = loadTopicFilter();
    const current = existing?.groups ?? [];
    if (current.includes(group)) return;
    setFeedExhaustion(null);
    saveTopicFilter({
      groups: [...current, group],
      ...(existing?.categories ? { categories: existing.categories } : {}),
    });
  }, []);

  const handleShowEverything = useCallback(() => {
    // End-of-picks "Show everything": clear the filter (≡ no filter) and dismiss
    // the exhaustion surface; the subscription refetches the unfiltered feed.
    setFeedExhaustion(null);
    saveTopicFilter({ groups: [] });
  }, []);

  const handleHelpOpened = useCallback((trigger: 'swipe' | 'keyboard' | 'a11y') => {
    if (trigger === 'swipe') {
      setTipState((prev) => markHelpGestureUsed(prev));
      setActiveTip((prev) => (prev?.id === 'help_gesture' ? null : prev));
    }
  }, []);

  const handleVerticalNavigation = useCallback((method: 'swipe' | 'button') => {
    warmStartTouchedRef.current = true;
    if (method === 'swipe') {
      tipSessionRef.current.usedNextOnlyInSession = false;
      setTipState((prev) => markVerticalSwipeUsed(prev));
    }
  }, []);

  const handleDismissTip = useCallback((tipId: ContextualTipId) => {
    setTipState((prev) => dismissContextualTip(prev, tipId));
    setActiveTip((prev) => (prev?.id === tipId ? null : prev));
    telemetryQueue.recordTipDismissed(tipId);
  }, []);

  const handleMediaReplaced = useCallback(
    (topicId: string, cardId: string, media: ReplacementMedia) => {
      const sourceId = cardId.replace(/_part_\d+$/, '');
      setTopics((prev) =>
        prev.map((t) => {
          if (t.id !== topicId) return t;
          const sourceIdx = t.cards.findIndex((c) => c.id === sourceId);
          if (sourceIdx === -1) return t;
          const source = t.cards[sourceIdx];
          const updated: FeedCard = {
            ...source,
            mediaType: media.mediaType,
            mediaTier: media.mediaTier,
            mediaSource: media.mediaSource,
            mediaUrl: media.mediaUrl,
            videoUrl: media.videoUrl,
            videoThumbnailUrl: media.videoThumbnailUrl || media.mediaUrl,
            youtubeVideoId: media.youtubeVideoId,
            mediaAttribution: media.attribution || source.mediaAttribution,
            mediaCaption: media.caption,
          };
          const cards = t.cards.map((c) => (c.id === sourceId ? updated : c));
          const next: TopicDirectoryItem = { ...t, cards };
          if (source.cardType === 'narrative') {
            next.leadImage = updated.mediaUrl || next.leadImage;
            next.leadAttribution = updated.mediaAttribution || next.leadAttribution;
            next.videoUrl = updated.videoUrl;
            next.mediaType = updated.mediaType;
            next.youtubeVideoId = updated.youtubeVideoId;
          }
          return next;
        })
      );
    },
    []
  );

  const frameClassName = isWide
    ? 'w-full h-full relative'
    : mode === 'tablet-portrait'
      ? 'w-full h-full max-w-[640px] bg-[#F7F5EE] relative'
      : 'w-full h-full max-w-2xl bg-[#F7F5EE] md:shadow-2xl md:border-x md:border-[#10231A]/10 relative';

  return (
    <main className="relative w-full h-[100dvh] bg-[#F7F5EE] flex items-center justify-center overflow-hidden">
      {deepLinkLoading ? (
        <div className={`${frameClassName} flex items-center justify-center`}>
          <div className="flex flex-col items-center gap-3 text-[#5B6B61]">
            <div className="w-8 h-8 border-2 border-[#CFE8D5] border-t-[#1F7A4D] rounded-full animate-spin riffle-motion" />
            <span className="text-[12px] font-mono font-medium uppercase tracking-[0.14em]">Loading…</span>
          </div>
        </div>
      ) : (
        /* Full-width on Desktop / Tablet Landscape, Centered Column on Tablet Portrait & Mobile */
        <div className={frameClassName}>
          <FeedContainer
            topics={bootFeedPending ? NO_TOPICS : topics}
            savedCardIds={savedCardIds}
            onSaveToggle={handleSaveToggle}
            onLoadMoreTopics={handleLoadMoreTopics}
            onActiveTopicChange={handleActiveTopicChange}
            isLoadingMoreTopics={isLoadingMoreTopics}
            loadMoreFailed={loadMoreFailed}
            onRetryLoadMoreTopics={() => void handleLoadMoreTopics({ force: true })}
            completedFactTopicIds={completedFactTopicIds}
            onActiveFactIndexChange={handleFactIndexChange}
            onActiveSummaryChange={setIsSummaryCardActive}
            initialFactIndexFor={handleFactIndexFor}
            onRelatedTopicClick={handleRelatedTopicClick}
            initialTopicId={deepLinkTopicId ?? undefined}
            onMediaReplaced={handleMediaReplaced}
            showIntroRow={cadence.shouldShowIntro}
            isFirstVisit={!cadence.isRepeatVisit}
            retiredLanding={retiredLanding}
            retiredTopicTitle={retiredTopicTitle}
            keepReadingTopicState={keepReading}
            keepReadingForTopic={(topicId) => void handleKeepReading(topicId)}
            keepReadingAdvanceTopic={keepReadingAdvance ?? undefined}
            jumpToTopicRequest={jumpRequest ?? undefined}
            onOnboardingComplete={handleOnboardingComplete}
            onHelpOpened={handleHelpOpened}
            onVerticalNavigation={handleVerticalNavigation}
            readTodayCount={readTodayCount}
            feedExhaustion={getFeedConfig().flags.topicOnboarding ? feedExhaustion : null}
            selectedTopicGroups={getFeedConfig().flags.topicOnboarding ? currentTopicGroups : NO_TOPIC_GROUPS}
            servingTopicGroups={topicServingGroups}
            onAddTopic={handleAddTopic}
            onEditTopics={handleOpenTopicEditor}
            onShowEverything={handleShowEverything}
          />
        </div>
      )}

      {/* V1 rabbit-hole top chrome (docs/v2/phase_5 task 1): the quiet
          "← Back to feed" pill (visible only while the trail stack is
          non-empty) + the Saved entry point with its count badge. */}
      {!deepLinkLoading && (trail.length > 0 || !isSummaryCardActive) && (
        <div className="fixed top-3 right-3 md:top-4 md:right-4 z-[70] flex items-center gap-2">
          {trail.length > 0 && (
            <button
              type="button"
              onClick={handleBackToFeed}
              className="h-11 min-h-[44px] md:h-9 px-4 rounded-full bg-[#10231A] text-[#F7F5EE] text-[13px] font-medium shadow-[0_6px_20px_rgba(16,35,26,0.25)] flex items-center gap-1.5 cursor-pointer hover:bg-[#1F7A4D] transition-colors active:scale-95 focus-visible:outline-2 focus-visible:outline-[#1F7A4D] focus-visible:outline-offset-2"
              aria-label="Back to feed"
            >
              <span aria-hidden="true">←</span> Back to feed
            </button>
          )}
          {!isSummaryCardActive && (
            <button
              ref={savedDrawerTriggerRef}
              type="button"
              onClick={() => setSavedDrawerOpen(true)}
              aria-label={`Saved topics${savedCardIds.size > 0 ? ` (${savedCardIds.size})` : ''}`}
              title="Saved topics"
              // story: e06s02 — 44px at mobile, 36px from `md:` up: the desktop header measured 36x36 against
              // the house floor. The utility restores 44 without changing the visible button at any width.
              className="relative riffle-hit-44 h-11 w-11 md:h-9 md:w-9 rounded-full bg-[#F7F5EE]/95 backdrop-blur flex items-center justify-center cursor-pointer hover:bg-[#EFECE2] transition-colors active:scale-95 focus-visible:outline-2 focus-visible:outline-[#1F7A4D] focus-visible:outline-offset-2"
            >
              <LibraryBig className={`w-[18px] h-[18px] ${savedCardIds.size > 0 ? 'text-[#18623D]' : 'text-[#5B6B61]'}`} />
              {savedCardIds.size > 0 && (
                <span className="absolute -top-0.5 -right-0.5 min-w-[18px] h-[18px] px-1 rounded-full bg-[#18623D] text-white text-[11px] font-mono font-medium flex items-center justify-center">
                  {savedCardIds.size}
                </span>
              )}
            </button>
          )}
        </div>
      )}

      {/* V1 Saved drawer (docs/v2/phase_5 task 3) */}
      <SavedDrawer
        open={savedDrawerOpen}
        onClose={() => setSavedDrawerOpen(false)}
        entries={savedDrawerEntries}
        onJump={(topicId, title) => void handleJumpToSavedTopic(topicId, title)}
        onRemove={(topicId) => handleSaveToggle(topicId)}
        restoreFocusTo={() => savedDrawerTriggerRef.current}
        topicGroups={currentTopicGroups}
        showTopicSection={getFeedConfig().flags.topicOnboarding}
        onEditTopics={handleOpenTopicEditor}
      />

      {/* e12s04 (ADR-0013 §5.5): first-run topic picker overlay. Portaled to
          body in the browser (inline under SSR for testable markup — ADR-0015);
          the refine surface is an inline accordion inside the overlay (the
          phone sheet's portal is retired — ADR-0015 addendum). z-[85] sits
          above the chrome (z-[70]) and Saved drawer (z-[80]). */}
      <TopicPicker
        open={topicPickerOpen}
        mode="onboarding"
        initialFilter={EMPTY_TOPIC_PICKER_FILTER}
        servingGroups={topicServingGroups}
        onDone={handleTopicPickerDone}
      />

      {/* e12s05: topic editor overlay — reuses the e12s04 picker in edit mode.
          Opened from the Saved drawer ("Your topics" → Edit topics) or the
          end-of-picks slide ("Edit topics"). Prefills with the current filter;
          APPLY persists (source 'editor') + refetches; Cancel discards. */}
      <TopicPicker
        open={topicEditorOpen}
        mode="edit"
        initialFilter={topicEditorInitialFilter}
        servingGroups={topicServingGroups}
        onDone={handleTopicEditorDone}
        onCancel={handleTopicEditorCancel}
      />

      {/* V1 first-save disclosure (docs/v2/phase_5 task 2): one-time,
          non-blocking, per device. */}
      {firstSaveNotice && (
        <div
          role="status"
          className="fixed bottom-5 inset-x-0 z-[90] flex justify-center px-4 pointer-events-none"
        >
          <div className="pointer-events-auto flex items-center gap-3 bg-[#10231A] text-[#F7F5EE] rounded-full pl-4 pr-2 py-2 shadow-[0_10px_30px_rgba(16,35,26,0.35)] riffle-toast-enter riffle-motion max-w-[440px]">
            <Bookmark className="w-4 h-4 text-[#C6F04A] fill-current shrink-0" />
            <span className="text-[13px] leading-snug">
              Saved on this device only — no account required.
            </span>
            <button
              type="button"
              onClick={() => setFirstSaveNotice(false)}
              aria-label="Dismiss"
              className="h-9 w-9 rounded-full flex items-center justify-center text-[#F7F5EE]/70 hover:text-[#F7F5EE] hover:bg-white/10 transition-colors cursor-pointer shrink-0"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}
    </main>
  );
}

