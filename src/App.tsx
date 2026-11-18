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
} from './services/telemetryService';
import {
  fetchRecommendationFeed,
  fetchSharedTopicStatus,
  fetchSharedTopic,
  fetchTopicChapters,
  loadSavedTopicsCache,
  saveSavedTopicsCache,
  deleteServerBookmark,
} from './services/feedService';
import { FeedContainer } from './components/FeedContainer';
import { SavedTopicsDrawer } from './components/SavedTopicsDrawer';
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
import { getFeedConfig, configureFeedConfig, FeedFeatureFlags } from './config/feedConfig';
import { normalizeTopicKey } from './utils/textCleaner';
import { isDeckComplete, getDeckTakeaways, getDeckReadSeconds } from './utils/topicDeck';
import { initGlobalMediaSuppression, ReplacementMedia } from './services/mediaSuppression';
import { useLayoutMode } from './hooks/useLayoutMode';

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

  // First-visit-only intro cadence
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

  useEffect(() => {
    fetch('/api/flags')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        const flags = d?.flags as Partial<FeedFeatureFlags> | undefined;
        if (!flags) return;
        configureFeedConfig({ flags });
        setCadence(
          evaluateIntroCadence({
            meta: loadVisitMeta(),
            hasDeepLink: deepLink.cardId !== null,
          })
        );
      })
      .catch(() => {});
  }, [deepLink.cardId]);

  useEffect(() => {
    return initGlobalMediaSuppression();
  }, []);

  const batchSeedBase = useMemo(() => `sess_${Date.now()}`, []);
  const batchCounterRef = useRef(0);

  const [progressMap, setProgressMap] = useState<ProgressMap>(loadProgress);
  const progressMapRef = useRef<ProgressMap>(progressMap);
  useEffect(() => {
    progressMapRef.current = progressMap;
  }, [progressMap]);

  const initialRecentTitles = useMemo(() => loadRecentTopicTitles(), []);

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
  const topicsRef = useRef<TopicDirectoryItem[]>(initialWarmTopics);
  useEffect(() => {
    topicsRef.current = topics;
  }, [topics]);

  const [, setActiveTopic] = useState<TopicDirectoryItem>(initialWarmTopics[0]);
  const [deepLinkTopicId, setDeepLinkTopicId] = useState<string | null>(null);
  const [shareLandingTopicId, setShareLandingTopicId] = useState<string | null>(null);
  const [deepLinkLoading, setDeepLinkLoading] = useState(deepLink.cardId !== null);
  const [retiredShareNotice, setRetiredShareNotice] = useState<{
    title?: string | null;
    todayTopic?: TopicDirectoryItem | null;
  } | null>(null);

  const [isLoadingMoreTopics, setIsLoadingMoreTopics] = useState(false);
  const [loadMoreFailed, setLoadMoreFailed] = useState(false);
  const [loadingChapterTopicIds, setLoadingChapterTopicIds] = useState<Set<string>>(() => new Set());

  const [savedDrawerOpen, setSavedDrawerOpen] = useState(false);
  const [savedTopicsCache, setSavedTopicsCache] = useState<TopicDirectoryItem[]>(() => loadSavedTopicsCache());
  const [trailReturnStack, setTrailReturnStack] = useState<Array<{ topicId: string; title: string }>>([]);
  const [jumpToTopicRequest, setJumpToTopicRequest] = useState<{ topicId: string; nonce: number } | null>(null);
  const jumpNonceRef = useRef(1);

  const [completedFactTopicIds, setCompletedFactTopicIds] = useState<Set<string>>(
    () =>
      new Set([
        ...SEED_TOPICS.map((t) => t.id),
        ...initialWarmTopics.filter((t) => isDeckComplete(t)).map((t) => t.id),
      ])
  );

  const isFetchingMoreRef = useRef(false);
  const consecutiveEmptyFetchesRef = useRef(0);
  const lastFetchFinishedAtRef = useRef(0);
  const handleLoadMoreTopicsRef = useRef<(options?: { force?: boolean }) => Promise<void>>(async () => {});

  const rejectedCardIdsRef = useRef<Set<string>>(new Set());
  const seenCardIdsRef = useRef<Set<string>>(
    new Set(initialWarmTopics.flatMap((t) => [t.id, ...(t.cards || []).map((c) => c.id)]))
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
        since: cadence.previousVisitAtIso,
      };
    },
    [userSession.savedCards, cadence.previousVisitAt, cadence.previousVisitAtIso]
  );

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onFeedbackSync = (e: Event) => {
      const detail = (e as CustomEvent<{ cardId: string; vote: 'up' | 'down' | null }>).detail;
      if (!detail?.cardId) return;
      if (detail.vote === 'down') {
        evictFromFreshCache(detail.cardId);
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

  // Initialize device auth, sync bookmarks, resolve deep link, and fetch initial feed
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
                const serverIds = serverBookmarks.map((b) => b.topicId).filter(Boolean);
                setUserSession((prev) => {
                  const merged = Array.from(new Set([...prev.savedCards, ...serverIds]));
                  const updated = { ...prev, savedCards: merged };
                  saveUserSession(updated);
                  return updated;
                });
                // Hydrate any missing cached TopicDirectoryItems for saved ids
                const cachedIds = new Set(
                  loadSavedTopicsCache().flatMap((t) => [t.id, t.cardId || ''])
                );
                const missing = serverIds.filter((id) => !cachedIds.has(id)).slice(0, 12);
                if (missing.length > 0) {
                  const hydrated = (await Promise.all(missing.map((id) => fetchSharedTopic(id))))
                    .filter((t): t is TopicDirectoryItem => Boolean(t));
                  if (!cancelled && hydrated.length > 0) {
                    setSavedTopicsCache((prev) => {
                      const existing = new Set(prev.map((t) => t.id));
                      const merged = [...prev, ...hydrated.filter((h) => !existing.has(h.id))];
                      saveSavedTopicsCache(merged);
                      return merged;
                    });
                  }
                }
              }
            }
          }
        } catch (err) {
          console.warn('Auto-auth handshake initialization notice:', err);
        }

        if (cancelled) return;

        // Deep link resolution with calm archival landing card for retired/missing links
        let resolvedFoundSharedId: string | null = null;
        if (deepLink.cardId) {
          const resolution = await fetchSharedTopicStatus(deepLink.cardId);
          if (cancelled) return;
          if (resolution.status === 'found') {
            const shared = resolution.topic;
            resolvedFoundSharedId = shared.cardId || shared.id;
            markTopicsSeen([shared]);
            setTopics((prev) => [shared, ...prev.filter((p) => p.id !== shared.id)]);
            setActiveTopic(shared);
            setDeepLinkTopicId(shared.id);
            setShareLandingTopicId(shared.id);
            if (isDeckComplete(shared)) {
              setCompletedFactTopicIds((prev) =>
                prev.has(shared.id) ? prev : new Set(prev).add(shared.id)
              );
            }
          } else if (resolution.status === 'retired') {
            if (resolution.todayTopic) {
              const today = resolution.todayTopic;
              markTopicsSeen([today]);
              setTopics((prev) => [
                today,
                ...prev.filter((p) => p.id !== today.id && !p.isTodayFeature && !p.isTodaysTopic),
              ]);
              if (isDeckComplete(today)) {
                setCompletedFactTopicIds((prev) =>
                  prev.has(today.id) ? prev : new Set(prev).add(today.id)
                );
              }
            }
            setRetiredShareNotice({
              title: resolution.title,
              todayTopic: resolution.todayTopic ?? null,
            });
          } else {
            setRetiredShareNotice({ title: null, todayTopic: null });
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
            since: excl.since,
            sharedTopicId: resolvedFoundSharedId,
            batchSeed: seed,
            includeTodayFeature: true,
          }
        );
        if (cancelled) return;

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
              since: excl.since,
              sharedTopicId: resolvedFoundSharedId,
              batchSeed: `${seed}_retry`,
              includeTodayFeature: true,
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
            topUpFreshCache(unseen, {
              excludedIds: new Set(initialWarmTopics.map((t) => t.id)),
              excludedTitles: new Set(initialWarmTopics.map((t) => t.displayName)),
            });
            markTopicsSeen(unseen);

            const todayTopic = unseen.find((t) => t.isTodaysTopic || t.isTodayFeature);
            const rest = unseen.filter((t) => !t.isTodaysTopic && !t.isTodayFeature);
            setTopics((prev) => {
              // Pin Today's topic at index 0 when not deep-linking to an active shared topic
              if (todayTopic && !resolvedFoundSharedId) {
                const withoutToday = prev.filter(
                  (t) => t.id !== todayTopic.id && !t.isTodayFeature && !t.isTodaysTopic
                );
                return [todayTopic, ...withoutToday, ...rest];
              }
              return [...prev, ...unseen];
            });
          }
        }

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

  const savedTopicsList = useMemo(() => {
    const byId = new Map<string, TopicDirectoryItem>();
    for (const t of [...savedTopicsCache, ...topics]) {
      const canonical = t.cardId || t.id;
      byId.set(t.id, t);
      byId.set(canonical, t);
    }
    const result: TopicDirectoryItem[] = [];
    const seenTopicIds = new Set<string>();
    for (const id of userSession.savedCards) {
      const match = byId.get(id);
      if (match && !seenTopicIds.has(match.id)) {
        seenTopicIds.add(match.id);
        result.push(match);
      }
    }
    return result;
  }, [userSession.savedCards, savedTopicsCache, topics]);

  const handleSaveToggle = useCallback((cardId: string) => {
    const match = topicsRef.current.find(
      (t) => t.id === cardId || t.cardId === cardId || t.cards[0]?.id === cardId
    );
    const deviceId = getDeviceId();

    setUserSession((prev) => {
      const matchIds = match
        ? new Set([cardId, match.id, match.cardId || '', match.cards[0]?.id || ''].filter(Boolean))
        : new Set([cardId]);
      const currentlySaved = prev.savedCards.some((id) => matchIds.has(id));
      const nextSaved = currentlySaved
        ? prev.savedCards.filter((id) => !matchIds.has(id))
        : [...prev.savedCards, cardId];

      const updated: UserSession = {
        ...prev,
        savedCards: nextSaved,
      };
      saveUserSession(updated);

      if (!currentlySaved) {
        telemetryQueue.recordTopicSave(cardId, match?.id);
        fetch('/api/bookmarks', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ deviceId, topicId: cardId }),
        }).catch((err) => console.warn('Cloud bookmark persist notice:', err));
      } else {
        for (const id of matchIds) {
          void deleteServerBookmark(deviceId, id);
        }
      }

      return updated;
    });

    setSavedTopicsCache((prev) => {
      const matchIds = match
        ? new Set([cardId, match.id, match.cardId || '', match.cards[0]?.id || ''].filter(Boolean))
        : new Set([cardId]);
      const exists = prev.some((t) => matchIds.has(t.id) || (t.cardId && matchIds.has(t.cardId)));
      let next: TopicDirectoryItem[];
      if (exists) {
        next = prev.filter((t) => !matchIds.has(t.id) && !(t.cardId && matchIds.has(t.cardId)));
      } else if (match) {
        next = [match, ...prev];
      } else {
        next = prev;
      }
      saveSavedTopicsCache(next);
      return next;
    });
  }, []);

  const handleSelectSavedTopic = useCallback(
    (savedTopic: TopicDirectoryItem) => {
      const exists = topicsRef.current.some((t) => t.id === savedTopic.id);
      if (!exists) {
        markTopicsSeen([savedTopic]);
        setTopics((prev) => [...prev, savedTopic]);
      }
      jumpNonceRef.current += 1;
      setJumpToTopicRequest({ topicId: savedTopic.id, nonce: jumpNonceRef.current });
    },
    [markTopicsSeen]
  );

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
      const hasTodayAlready = topicsRef.current.some((t) => t.isTodayFeature);

      const { topics: newFeedTopics, rawCards } = await fetchRecommendationFeed(
        excl.seenIds,
        TARGET_BATCH_SIZE,
        'automatic',
        excl.seenTitles,
        {
          skippedIds: excl.skippedIds,
          skippedTitles: excl.skippedTitles,
          lastVisitAt: excl.lastVisitAt,
          since: excl.since,
          batchSeed: seed,
          includeTodayFeature: !hasTodayAlready,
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

      if (acceptedTotal < TARGET_BATCH_SIZE) {
        const needed = TARGET_BATCH_SIZE - acceptedTotal;
        await fetchDiscoveryTopics(needed, new Set(seenTopicKeysRef.current), {
          chunkSize: CHUNK_SIZE,
          onBatch: (chunk) => {
            acceptAndAppend(chunk);
          },
        });
      }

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

      const targetTopic = topicsRef.current.find((t) => t.id === topicId);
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
    [markFactsCompleted]
  );

  // Multi-chapter "Keep Reading" stream from Fact cards & SummaryCard
  const handleKeepReading = useCallback(async (topicId: string): Promise<string | null> => {
    const target = topicsRef.current.find((t) => t.id === topicId);
    if (!target) return null;

    setLoadingChapterTopicIds((prev) => new Set(prev).add(topicId));
    try {
      const afterSection = target.lastLoadedSectionIndex ?? 0;
      const res = await fetchTopicChapters(target.cardId || target.id, afterSection, 3);

      const baseCardId = target.cardId || target.id;
      const sourceUrl = target.cards[0]?.sourceUrl || '';
      const rawNewCards: FeedCard[] = [];
      for (const ch of res.chapters) {
        ch.passages.forEach((passage, idx) => {
          const useChapterMedia = idx === 0 && Boolean(ch.mediaUrl);
          rawNewCards.push({
            id: `${baseCardId}_ch_${ch.sectionIndex}_${idx + 1}`,
            topicId: target.id,
            topicSlug: target.slug,
            topicDisplayName: target.displayName,
            cardType: 'statement',
            title: `${target.displayName} — ${ch.sectionTitle}`,
            focusTag: ch.sectionTitle.toUpperCase(),
            sectionTitle: ch.sectionTitle,
            chapterIndex: ch.sectionIndex,
            isChapterCard: true,
            extractText: passage,
            mediaUrl: useChapterMedia ? ch.mediaUrl : undefined,
            mediaType: useChapterMedia ? ch.mediaType || 'image' : 'text_dominant',
            mediaAttribution: useChapterMedia ? ch.mediaAttribution : undefined,
            sourceUrl,
            citationsCount: 0,
            historicalRevisions: 0,
            globalDailyReaders: 0,
            wikipediaClicks: 0,
            citationClicks: 0,
            dwellTimeSeconds: 0,
            attentionVelocity: 0,
            articleWordCount: target.articleWordCount,
            internalLinksDegree: target.internalLinksDegree,
          });
        });
      }

      const existingIds = new Set(target.cards.map((c) => c.id));
      const existingNorms = new Set(
        target.cards.map((c) => c.extractText.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 60))
      );
      const uniqueNew = rawNewCards.filter((c) => {
        const norm = c.extractText.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 60);
        return norm.length > 0 && !existingIds.has(c.id) && !existingNorms.has(norm);
      });
      const firstAddedId = uniqueNew.length > 0 ? uniqueNew[0].id : null;

      setTopics((prev) =>
        prev.map((t) => {
          if (t.id !== topicId) return t;
          const prevIds = new Set(t.cards.map((c) => c.id));
          const prevNorms = new Set(
            t.cards.map((c) => c.extractText.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 60))
          );
          const toAppend = rawNewCards.filter((c) => {
            const norm = c.extractText.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 60);
            return norm.length > 0 && !prevIds.has(c.id) && !prevNorms.has(norm);
          });
          const updatedCards = [...t.cards, ...toAppend];
          return {
            ...t,
            cards: updatedCards,
            hasMoreChapters: res.hasMore && (toAppend.length > 0 || res.chapters.length > 0),
            lastLoadedSectionIndex: res.nextAfterSection,
            loadedExtraChapters: (t.loadedExtraChapters ?? 0) + toAppend.length,
            takeaways: getDeckTakeaways({ cards: updatedCards, featuredQuote: t.featuredQuote }),
            estimatedReadSeconds: getDeckReadSeconds({
              cards: updatedCards,
              featuredQuote: t.featuredQuote,
            }),
          };
        })
      );

      return firstAddedId;
    } finally {
      setLoadingChapterTopicIds((prev) => {
        const next = new Set(prev);
        next.delete(topicId);
        return next;
      });
    }
  }, []);

  const handleFactIndexChange = useCallback(
    (topicId: string, index: number, total: number) => {
      const targetTopic = topicsRef.current.find((t) => t.id === topicId);
      setProgressMap((prev) =>
        recordFactIndex(prev, topicId, index, total, {
          cardId: targetTopic?.cardId,
          title: targetTopic?.displayName,
        })
      );
    },
    []
  );

  const handleFactIndexFor = useCallback(
    (topicId: string) => {
      if (deepLinkTopicId && topicId === deepLinkTopicId) return deepLink.cardIndex;
      return resumeIndexFor(topicId, progressMap);
    },
    [deepLinkTopicId, deepLink, progressMap]
  );

  const handleRelatedTopicClick = useCallback(
    async (title: string, fromTopicId: string) => {
      const key = normalizeTopicKey(title);
      const existing = topicsRef.current.find(
        (t) => normalizeTopicKey(t.displayName) === key || normalizeTopicKey(t.slug) === key
      );
      if (existing) {
        setTrailReturnStack((prev) => [...prev, { topicId: fromTopicId, title }]);
        jumpNonceRef.current += 1;
        setJumpToTopicRequest({ topicId: existing.id, nonce: jumpNonceRef.current });
        return;
      }

      const related = await fetchRelatedTopic(title);
      if (!related) return;
      markTopicsSeen([related]);
      setTrailReturnStack((prev) => [...prev, { topicId: fromTopicId, title: related.displayName }]);
      setTopics((prev) => {
        const idx = prev.findIndex((t) => t.id === fromTopicId);
        if (idx === -1) return [...prev, related];
        return [...prev.slice(0, idx + 1), related, ...prev.slice(idx + 1)];
      });
      jumpNonceRef.current += 1;
      setJumpToTopicRequest({ topicId: related.id, nonce: jumpNonceRef.current });
    },
    [markTopicsSeen]
  );

  const handleBackToFeed = useCallback(() => {
    setTrailReturnStack((prev) => {
      if (prev.length === 0) return prev;
      const last = prev[prev.length - 1];
      jumpNonceRef.current += 1;
      setJumpToTopicRequest({ topicId: last.topicId, nonce: jumpNonceRef.current });
      return prev.slice(0, -1);
    });
  }, []);

  const handleActiveTopicChange = useCallback((topic: TopicDirectoryItem) => {
    setActiveTopic(topic);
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
  }, []);

  const handleOnboardingComplete = useCallback(() => {
    markIntroSeen();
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

  const resolvedTodayTopic =
    retiredShareNotice?.todayTopic ||
    topics.find((t) => t.isTodaysTopic || t.isTodayFeature) ||
    null;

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
        <div className={frameClassName}>
          <FeedContainer
            topics={topics}
            savedCardIds={savedCardIds}
            onSaveToggle={handleSaveToggle}
            savedCount={userSession.savedCards.length}
            onOpenSaved={() => setSavedDrawerOpen(true)}
            canReturnToFeed={trailReturnStack.length > 0}
            onBackToFeed={handleBackToFeed}
            onLoadMoreTopics={handleLoadMoreTopics}
            onLoadMoreFactsForTopic={handleLoadMoreFactsForTopic}
            onKeepReading={handleKeepReading}
            loadingChapterTopicIds={loadingChapterTopicIds}
            onActiveTopicChange={handleActiveTopicChange}
            isLoadingMoreTopics={isLoadingMoreTopics}
            loadMoreFailed={loadMoreFailed}
            onRetryLoadMoreTopics={() => void handleLoadMoreTopics({ force: true })}
            completedFactTopicIds={completedFactTopicIds}
            onActiveFactIndexChange={handleFactIndexChange}
            initialFactIndexFor={handleFactIndexFor}
            onRelatedTopicClick={handleRelatedTopicClick}
            initialTopicId={deepLinkTopicId ?? undefined}
            shareLandingTopicId={shareLandingTopicId}
            jumpToTopicRequest={jumpToTopicRequest}
            onMediaReplaced={handleMediaReplaced}
            showIntroRow={cadence.shouldShowIntro}
            retiredShareNotice={
              retiredShareNotice
                ? {
                    title: retiredShareNotice.title,
                    todayTopicTitle: resolvedTodayTopic?.displayName ?? null,
                  }
                : null
            }
            onOnboardingComplete={handleOnboardingComplete}
            readTodayCount={readTodayCount}
          />
        </div>
      )}

      <SavedTopicsDrawer
        open={savedDrawerOpen}
        savedTopics={savedTopicsList}
        onClose={() => setSavedDrawerOpen(false)}
        onSelectTopic={handleSelectSavedTopic}
        onRemoveTopic={(id) => handleSaveToggle(id)}
      />
    </main>
  );
}
