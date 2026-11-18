import React, { useState, useCallback, useMemo, useEffect, useRef } from 'react';
import { FeedCard, TopicDirectoryItem, UserSession } from './types';
import { SEED_TOPICS } from './data/seedTopics';
import { fetchAdditionalFacts, fetchRandomHistoricalTopics, fetchDiscoveryTopics, fetchRelatedTopic } from './services/wikipediaService';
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
import { chaptersToFeedCards } from './utils/chapterCards';
import { FeedContainer } from './components/FeedContainer';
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
import { isDeckComplete, getDeckTakeaways, getDeckReadSeconds } from './utils/topicDeck';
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

export default function App() {
  const { isWide, mode } = useLayoutMode();
  const [userSession, setUserSession] = useState<UserSession>(getOrCreateUserSession);
  const deepLink = useMemo(() => parseDeepLink(), []);

  // Section 2: Evaluate 14-day intro cadence once at startup before recording visit start.
  const [cadence, setCadence] = useState(() =>
    evaluateIntroCadence({
      meta: loadVisitMeta(),
      hasDeepLink: deepLink.cardId !== null,
    })
  );
  const visitRecordedRef = useRef(false);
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

  // Hydrate global reported-media suppression from server + Firestore on boot
  useEffect(() => {
    return initGlobalMediaSuppression();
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

  // V1 "Keep reading" (docs/v2/phase_4 task 4): per-topic chapter state.
  //   lastIndex   — last chapterIndex served (pagination cursor)
  //   hasMore     — server reports chapters remain past the current deck
  //   loading     — a chapter fetch is in flight (inline button state)
  const [keepReading, setKeepReading] = useState<
    Record<string, { lastIndex: number; hasMore: boolean; loading: boolean }>
  >({});
  const keepReadingRef = useRef(keepReading);
  useEffect(() => {
    keepReadingRef.current = keepReading;
  }, [keepReading]);
  // Topics whose decks are extended by server chapters (excludes the legacy
  // Wikipedia "load more facts" path).
  const [chaptersSeenTopics, setChaptersSeenTopics] = useState<Set<string>>(new Set());
  const chaptersSeenTopicsRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    chaptersSeenTopicsRef.current = chaptersSeenTopics;
  }, [chaptersSeenTopics]);
  // Advance request: after a chapter batch appends, scroll the horizontal
  // carousel of the target topic to the first new slide.
  const [keepReadingAdvance, setKeepReadingAdvance] = useState<{
    topicId: string;
    cardId: string;
    nonce: number;
  } | null>(null);
  const advanceNonceRef = useRef(0);
  const [isLoadingMoreTopics, setIsLoadingMoreTopics] = useState(false);
  const [loadMoreFailed, setLoadMoreFailed] = useState(false);

  const [completedFactTopicIds, setCompletedFactTopicIds] = useState<Set<string>>(
    () =>
      new Set([
        ...SEED_TOPICS.map((t) => t.id),
        ...initialWarmTopics.filter((t) => isDeckComplete(t)).map((t) => t.id),
      ])
  );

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
    (async () => {
      try {
        try {
          const { deviceId } = await initDeviceHandshake();
          if (!cancelled && deviceId) {
            const res = await fetch(`/api/bookmarks?deviceId=${encodeURIComponent(deviceId)}`);
            if (!cancelled && res.ok) {
              const serverBookmarks: Array<{ topicId: string }> = await res.json();
              if (Array.isArray(serverBookmarks) && serverBookmarks.length > 0) {
                setUserSession((prev) => {
                  const merged = Array.from(
                    new Set([...prev.savedCards, ...serverBookmarks.map((b) => b.topicId)])
                  );
                  const updated = { ...prev, savedCards: merged };
                  saveUserSession(updated);
                  return updated;
                });
              }
            }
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
            setTopics((prev) => [...prev, ...unseen]);
          }
        }

        // If the server pool had fewer than 4 unseen topics (e.g. fresh deploy or
        // returning user who exhausted the pool), proactively start resolving
        // 1-3 live topics in the background right away rather than waiting for
        // the user to hit the loading screen.
        if (!cancelled && initialWarmTopics.length + addedInitialCount < 4) {
          void handleLoadMoreTopicsRef.current();
        }
      } catch (err) {
        console.warn('Initial recommendation feed prefetch notice:', err);
        setDeepLinkLoading(false);
      }
    })();
    return () => {
      cancelled = true;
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
        const deviceId = getDeviceId();
        fetch('/api/bookmarks', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ deviceId, topicId: cardId }),
        }).catch((err) => console.warn('Cloud bookmark persist notice:', err));
      }

      return updated;
    });
  }, []);

  const handleLoadMoreTopics = useCallback(async (options?: { force?: boolean }) => {
    const force = Boolean(options?.force);
    if (isFetchingMoreRef.current) {
      if (force) {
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

      topUpFreshCache(accepted, {
        excludedIds: seenCardIdsRef.current,
        excludedTitles: seenTitlesRef.current,
      });
      markTopicsSeen(accepted);
      setTopics((prev) => [...prev, ...accepted]);
      acceptedTotal += accepted.length;

      // Clear foreground loading state as soon as the first 1-3 topics arrive;
      // remaining topics continue loading in the background.
      setLoadMoreFailed(false);
      setIsLoadingMoreTopics(false);
      return accepted.length;
    };

    try {
      const excl = buildFeedExclusionArgs(
        Array.from(seenCardIdsRef.current),
        Array.from(seenTitlesRef.current)
      );
      batchCounterRef.current += 1;
      const seed = `${batchSeedBase}_page_${batchCounterRef.current}`;

      // 1. Primary: fast in-memory server recommendation feed pool
      const { topics: newFeedTopics, rawCards } = await fetchRecommendationFeed(
        excl.seenIds,
        TARGET_BATCH_SIZE,
        'automatic',
        excl.seenTitles,
        {
          skippedIds: excl.skippedIds,
          skippedTitles: excl.skippedTitles,
          lastVisitAt: excl.lastVisitAt,
          batchSeed: seed,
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

      // 2. Top up from live Wikipedia discovery categories in 1-3 topic chunks:
      //    each chunk resolves its media and renders immediately while the next
      //    chunk loads in the background.
      if (acceptedTotal < TARGET_BATCH_SIZE) {
        const needed = TARGET_BATCH_SIZE - acceptedTotal;
        await fetchDiscoveryTopics(needed, new Set(seenTopicKeysRef.current), {
          chunkSize: CHUNK_SIZE,
          onBatch: (chunk) => {
            acceptAndAppend(chunk);
          },
        });
      }

      // 3. Secondary top up from random historical Wikipedia topics if still short
      if (acceptedTotal < TARGET_BATCH_SIZE) {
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
      if (acceptedTotal === 0) {
        setLoadMoreFailed(true);
      }
      clearTimeout(loadingSafetyTimer);
      lastFetchFinishedAtRef.current = Date.now();
      isFetchingMoreRef.current = false;
      setIsLoadingMoreTopics(false);
    }
  }, [markTopicsSeen, buildFeedExclusionArgs, batchSeedBase]);

  useEffect(() => {
    handleLoadMoreTopicsRef.current = handleLoadMoreTopics;
  }, [handleLoadMoreTopics]);

  // Horizontal progressive loader
  const loadingFactTopicIdsRef = useRef<Set<string>>(new Set());
  const completedFactTopicIdsRef = useRef<Set<string>>(new Set());

  const markFactsCompleted = useCallback((topicId: string) => {
    completedFactTopicIdsRef.current.add(topicId);
    setCompletedFactTopicIds((prev) => new Set(prev).add(topicId));
  }, []);

  const handleLoadMoreFactsForTopic = useCallback(
    async (topicId: string) => {
      if (loadingFactTopicIdsRef.current.has(topicId) || completedFactTopicIdsRef.current.has(topicId)) {
        return;
      }

      // V1 (docs/v2/phase_4 task 4): topics whose articles are ingested as
      // chapters extend via "Keep reading" instead of the legacy Wikipedia
      // fact fetch — that affordance is fully removed for them.
      const target = topics.find((t) => t.id === topicId);
      if (target && ((target.chaptersRemaining ?? 0) > 0 || chaptersSeenTopicsRef.current.has(topicId))) {
        return;
      }

      const targetTopic = topics.find((t) => t.id === topicId);
      if (!targetTopic) return;

      loadingFactTopicIdsRef.current.add(topicId);

      try {
        const extraFacts = await fetchAdditionalFacts(targetTopic);
        if (extraFacts.length > 0) {
          setTopics((prev) =>
            prev.map((t) => {
              if (t.id === topicId) {
                const existingIds = new Set(t.cards.map((c) => c.id));
                const existingSnippets = new Set(
                  t.cards.map((c) => c.extractText.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 50))
                );
                const uniqueExtra = extraFacts.filter((ef) => {
                  const norm = ef.extractText.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 50);
                  return !existingIds.has(ef.id) && !existingSnippets.has(norm);
                });

                if (uniqueExtra.length === 0) {
                  markFactsCompleted(topicId);
                  return t;
                }

                const updatedCards = [...t.cards, ...uniqueExtra];

                return {
                  ...t,
                  cards: updatedCards,
                  takeaways: getDeckTakeaways({ cards: updatedCards, featuredQuote: t.featuredQuote }),
                  estimatedReadSeconds: getDeckReadSeconds({
                    cards: updatedCards,
                    featuredQuote: t.featuredQuote,
                  }),
                };
              }
              return t;
            })
          );
        } else {
          markFactsCompleted(topicId);
        }
      } finally {
        loadingFactTopicIdsRef.current.delete(topicId);
      }
    },
    [topics, markFactsCompleted]
  );

  // V1 "Keep reading" (docs/v2/phase_4 task 4): fetch the next batch of
  // ingested chapters for a topic, append them ahead of the End-of-Deck
  // summary card (append-only — existing slides keep identity), and advance
  // the horizontal carousel to the first new slide. When the server reports
  // no chapters remain, the deck is finished (the summary card confirms the
  // full article is covered).
  const handleKeepReading = useCallback(
    async (topicId: string) => {
      const st = keepReadingRef.current[topicId];
      if (st?.loading || (st && !st.hasMore)) return;
      const targetTopic = topics.find((t) => t.id === topicId);
      if (!targetTopic) return;
      const lastIndex = st?.lastIndex ?? -1;

      setKeepReading((prev) => ({
        ...prev,
        [topicId]: { lastIndex, hasMore: true, loading: true },
      }));

      try {
        const data = await fetchTopicChapters(topicId, lastIndex, 10);
        const fetched = data?.chapters ?? [];
        if (fetched.length === 0) {
          // No chapters available (article not ingested) → treat as covered.
          setKeepReading((prev) => ({
            ...prev,
            [topicId]: { lastIndex, hasMore: false, loading: false },
          }));
          return;
        }

        const newCards = chaptersToFeedCards(
          fetched,
          topicId,
          targetTopic.displayName,
          targetTopic.cards[0]?.sourceUrl || ''
        );
        const firstNewCardId = newCards[0]?.id;
        const hasMore = data?.hasMore ?? false;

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
              declaredCardCount: cards.length,
              takeaways: getDeckTakeaways({ cards, featuredQuote: t.featuredQuote }),
              estimatedReadSeconds: getDeckReadSeconds({ cards, featuredQuote: t.featuredQuote }),
              chaptersRemaining: hasMore ? Math.max(1, (t.chaptersRemaining ?? 1) - fetched.length) : 0,
            };
          })
        );

        const newLastIndex = Math.max(lastIndex, ...fetched.map((c) => c.chapterIndex));
        setKeepReading((prev) => ({
          ...prev,
          [topicId]: { lastIndex: newLastIndex, hasMore, loading: false },
        }));
        setChaptersSeenTopics((prev) => new Set(prev).add(topicId));

        // Article fully covered → the deck is complete (stops the legacy
        // resurfacing reservation + marks completion semantics).
        if (!hasMore) {
          setCompletedFactTopicIds((prev) => new Set(prev).add(topicId));
        }

        if (firstNewCardId) {
          advanceNonceRef.current += 1;
          setKeepReadingAdvance({ topicId, cardId: firstNewCardId, nonce: advanceNonceRef.current });
        }
      } finally {
        setKeepReading((prev) => {
          const cur = prev[topicId];
          return cur ? { ...prev, [topicId]: { ...cur, loading: false } } : prev;
        });
      }
    },
    [topics]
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

  const handleFactIndexFor = useCallback(
    (topicId: string) => {
      if (deepLinkTopicId && topicId === deepLinkTopicId) return deepLink.cardIndex;
      return resumeIndexFor(topicId, progressMap);
    },
    [deepLinkTopicId, deepLink, progressMap]
  );

  const handleRelatedTopicClick = useCallback(
    async (title: string) => {
      const key = normalizeTopicKey(title);
      if (seenTopicKeysRef.current.has(key)) return;
      // V1 funnel (docs/v2/phase_3 task 4): related-topic trail click.
      const src = activeTopicRef.current;
      if (src) {
        telemetryQueue.recordRelatedTopicClick(src.cardId || src.id, src.id, { relatedTitle: title });
      }
      const related = await fetchRelatedTopic(title);
      if (!related) return;
      const rKey = normalizeTopicKey(related.displayName);
      const rSlugKey = normalizeTopicKey(related.slug);
      if (seenTopicKeysRef.current.has(rKey) || seenTopicKeysRef.current.has(rSlugKey)) return;
      markTopicsSeen([related]);
      setTopics((prev) => [...prev, related]);
    },
    [markTopicsSeen]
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
  }, []);

  const handleHelpOpened = useCallback((trigger: 'swipe' | 'keyboard' | 'a11y') => {
    if (trigger === 'swipe') {
      setTipState((prev) => markHelpGestureUsed(prev));
      setActiveTip((prev) => (prev?.id === 'help_gesture' ? null : prev));
    }
  }, []);

  const handleVerticalNavigation = useCallback((method: 'swipe' | 'button') => {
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
            <div className="w-8 h-8 border-2 border-[#CFE8D5] border-t-[#1F7A4D] rounded-full animate-spin" />
            <span className="text-[12px] font-mono font-medium uppercase tracking-[0.14em]">Loading…</span>
          </div>
        </div>
      ) : (
        /* Full-width on Desktop / Tablet Landscape, Centered Column on Tablet Portrait & Mobile */
        <div className={frameClassName}>
          <FeedContainer
            topics={topics}
            savedCardIds={savedCardIds}
            onSaveToggle={handleSaveToggle}
            onLoadMoreTopics={handleLoadMoreTopics}
            onLoadMoreFactsForTopic={handleLoadMoreFactsForTopic}
            onActiveTopicChange={handleActiveTopicChange}
            isLoadingMoreTopics={isLoadingMoreTopics}
            loadMoreFailed={loadMoreFailed}
            onRetryLoadMoreTopics={() => void handleLoadMoreTopics({ force: true })}
            completedFactTopicIds={completedFactTopicIds}
            onActiveFactIndexChange={handleFactIndexChange}
            initialFactIndexFor={handleFactIndexFor}
            onRelatedTopicClick={handleRelatedTopicClick}
            initialTopicId={deepLinkTopicId ?? undefined}
            onMediaReplaced={handleMediaReplaced}
            showIntroRow={cadence.shouldShowIntro}
            retiredLanding={retiredLanding}
            retiredTopicTitle={retiredTopicTitle}
            keepReadingTopicState={keepReading}
            keepReadingForTopic={(topicId) => void handleKeepReading(topicId)}
            keepReadingAdvanceTopic={keepReadingAdvance ?? undefined}
            chaptersSeenTopicIds={chaptersSeenTopics}
            onOnboardingComplete={handleOnboardingComplete}
            onHelpOpened={handleHelpOpened}
            onVerticalNavigation={handleVerticalNavigation}
            readTodayCount={readTodayCount}
          />
        </div>
      )}
    </main>
  );
}

