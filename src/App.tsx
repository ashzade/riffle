import React, { useState, useCallback, useMemo, useEffect, useRef } from 'react';
import { FeedCard, TopicDirectoryItem, UserSession } from './types';
import { SEED_TOPICS } from './data/seedTopics';
import { fetchAdditionalFacts, fetchRandomHistoricalTopics, fetchDiscoveryTopics, fetchRelatedTopic, resolveTopicMediaInPlace } from './services/wikipediaService';
import { shuffleDiscoveryFeed } from './services/curationEngine';
import {
  getOrCreateUserSession,
  saveUserSession,
  initDeviceHandshake,
  getDeviceId,
  telemetryQueue,
} from './services/telemetryService';
import { fetchRecommendationFeed, fetchSharedTopic } from './services/feedService';
import { FeedContainer } from './components/FeedContainer';
import { HelpOverlay } from './components/HelpOverlay';
import {
  loadProgress,
  recordFactIndex,
  resumeIndexFor,
  loadRecentTopicTitles,
  recordRecentTopicTitle,
  classifyTopicExit,
  recordSkip,
  getSkippedTopicsForFeed,
  ProgressMap,
} from './services/topicProgress';
import { syncFeatureFlags, getFeatureFlags, useFeatureFlags } from './services/featureFlags';
import { markIntroSeen, markVisited, shouldShowIntro, loadIntroState } from './services/introState';
import { loadFeedBatch, saveFeedBatch, evictFeedTopics } from './services/feedCache';
import { getSessionId, recordVisitAndGetRepeatCount, nextBatchIndex } from './services/session';
import { hasFeedbackVote } from './services/feedbackState';
import { noteTopicViewed, recordPreviousSessionStats } from './services/tipService';
import { normalizeTopicKey } from './utils/textCleaner';
import { isDeckComplete, getDeckTakeaways, getDeckReadSeconds } from './utils/topicDeck';
import { ReplacementMedia } from './services/mediaSuppression';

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

function pickWarmStartTopics(recentTitles: string[]): TopicDirectoryItem[] {
  const recentKeys = new Set(recentTitles.map((t) => normalizeTopicKey(t)).filter(Boolean));
  const unseenSeeds = SEED_TOPICS.filter(
    (t) => !recentKeys.has(normalizeTopicKey(t.displayName)) && !recentKeys.has(normalizeTopicKey(t.slug))
  );
  const candidates =
    unseenSeeds.length >= 2
      ? shuffleDiscoveryFeed(unseenSeeds)
      : [...shuffleDiscoveryFeed(unseenSeeds), ...shuffleDiscoveryFeed(SEED_TOPICS.filter((t) => !unseenSeeds.includes(t)))];
  return candidates.slice(0, 2);
}

export default function App() {
  const [userSession, setUserSession] = useState<UserSession>(getOrCreateUserSession);

  const initialRecentTitles = useMemo(() => loadRecentTopicTitles(), []);
  // Warm-start with 2 rotated seed topics for instant first paint; /api/feed fills the rest
  const initialWarmTopics = useMemo(() => pickWarmStartTopics(initialRecentTitles), [initialRecentTitles]);
  const [topics, setTopics] = useState<TopicDirectoryItem[]>(initialWarmTopics);
  const [activeTopic, setActiveTopic] = useState<TopicDirectoryItem>(initialWarmTopics[0]);
  // Shared deep-link (docs/riffle-improvements.md §4): parsed once from the
  // URL. When present we resolve the topic, land on it, and show a loader until
  // it is ready so the user opens directly on the shared content.
  const deepLink = useMemo(() => parseDeepLink(), []);
  const [deepLinkTopicId, setDeepLinkTopicId] = useState<string | null>(null);
  const [deepLinkLoading, setDeepLinkLoading] = useState(deepLink.cardId !== null);
  const [isLoadingMoreTopics, setIsLoadingMoreTopics] = useState(false);
  // Topic IDs whose additional-facts fetch returned nothing new: their deck
  // will not grow, so the UI settles on the real (uncapped) deck size.
  // Seed decks are static (declaredCardCount derived from the built deck,
  // docs/riffle-improvements.md §3) — start them as fact-complete so the
  // reserved placeholder slots never render for them.
  const [completedFactTopicIds, setCompletedFactTopicIds] = useState<Set<string>>(
    () => new Set(SEED_TOPICS.map((t) => t.id))
  );

  // Topic progress state manager (docs/riffle-v2.md §4.2): per-topic
  // deck position persisted in localStorage for seamless resume.
  const [progressMap, setProgressMap] = useState<ProgressMap>(loadProgress);
  const progressMapRef = useRef(progressMap);
  useEffect(() => {
    progressMapRef.current = progressMap;
  }, [progressMap]);

  const isFetchingMoreRef = useRef(false);

  // Feed-improvements session state (docs/feed-improvements.md §1–§3):
  //   - flags: client mirror of the server feature flags (all off until sync)
  //   - introVisible: smart intro cadence (W1.1)
  //   - helpOpen: help overlay (W1.5)
  //   - repeatVisitCount / firstTopicId: contextual tip context (W1.6)
  //   - lastVisitAt: the user's PREVIOUS visit (new-arrival pool, W1.2)
  const flags = useFeatureFlags();
  const [introVisible, setIntroVisible] = useState(true);
  const [helpOpen, setHelpOpen] = useState(false);
  const repeatVisitCountRef = useRef(0);
  const firstTopicIdRef = useRef<string | null>(initialWarmTopics[0]?.id ?? null);
  const activeTopicRef = useRef(activeTopic);
  useEffect(() => {
    activeTopicRef.current = activeTopic;
  }, [activeTopic]);
  const topicsRef = useRef(topics);
  useEffect(() => {
    topicsRef.current = topics;
  }, [topics]);
  const lastVisitAtRef = useRef(0);

  // Boot: sync feature flags, record the visit (capturing the PREVIOUS visit
  // first — the feed's new-arrival pool needs it), count repeat visits, and
  // bank the previous session's Next-only stats for the contextual tips.
  useEffect(() => {
    syncFeatureFlags();
    lastVisitAtRef.current = loadIntroState().lastVisitAt;
    markVisited();
    repeatVisitCountRef.current = recordVisitAndGetRepeatCount();
    recordPreviousSessionStats();
  }, []);

  // Smart intro cadence (W1.1): flag off → always show (today's behavior).
  // Flag on → show only for new users or after a 14-day absence; a deep link
  // always bypasses the intro.
  useEffect(() => {
    if (!flags.introCadence) {
      setIntroVisible(true);
      return;
    }
    setIntroVisible(shouldShowIntro() && !deepLink.cardId);
  }, [flags.introCadence, deepLink.cardId]);

  // Help overlay keyboard access (W1.5): `?` or `H` anywhere; ArrowRight on a
  // topic's first card. The overlay never moves the user — feed state is
  // untouched, so closing returns to the exact topic + slide.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!getFeatureFlags().helpGesture) return;
      const tag = (e.target as HTMLElement | null)?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea') return;
      if (e.key === '?' || e.key === 'h' || e.key === 'H') {
        setHelpOpen(true);
        return;
      }
      if (e.key === 'ArrowRight') {
        const t = activeTopicRef.current;
        if (t && (progressMapRef.current[t.id]?.lastIndex ?? 0) === 0) {
          setHelpOpen(true);
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Card IDs and topic keys tracked locally for recommendation engine deduplication
  // Seeded with the warm-start topics plus rolling cross-session recent history.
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
      // Standardized decks (docs/riffle-improvements.md §3): pool topics
      // carry a declaredCardCount from the harvest; once the deck has reached
      // it, no fact streaming is expected, so mark the deck complete up front
      // (the reserved placeholder slots never render).
      if (isDeckComplete(t)) {
        setCompletedFactTopicIds((prev) => (prev.has(t.id) ? prev : new Set(prev).add(t.id)));
      }
    });
  }, []);

  // Fresh-feed cache drain (W1.3): the undelivered remainder of the last
  // batch, minus anything the user has since seen. Flag-gated; a new browser
  // session has no cache (sessionStorage) and fetches fresh from the server.
  const drainFeedCache = useCallback((limit: number): TopicDirectoryItem[] => {
    if (!getFeatureFlags().freshCache) return [];
    const cached = loadFeedBatch();
    if (cached.length === 0) return [];
    const fresh = cached.filter((t) => {
      const key = normalizeTopicKey(t.displayName);
      const slugKey = normalizeTopicKey(t.slug);
      return (
        !seenTopicKeysRef.current.has(key) &&
        !seenTopicKeysRef.current.has(slugKey) &&
        !seenTitlesRef.current.has(t.displayName)
      );
    });
    const take = fresh.slice(0, limit);
    if (take.length > 0) evictFeedTopics(take.map((t) => t.id));
    return take;
  }, []);

  // Feed request context (W1.2/W1.3): skipped topics with their skip
  // timestamps (server 24h cooldown), the session id, and the previous visit
  // timestamp. Titles are joined in so the server can match by title key too.
  const getFeedRequestOpts = useCallback(
    () => ({
      skippedIds: getSkippedTopicsForFeed(progressMapRef.current).map((s) => {
        const topic = topicsRef.current.find((t) => t.id === s.id);
        return { ...s, title: topic?.displayName };
      }),
      sessionId: getSessionId(),
      lastVisitAt: lastVisitAtRef.current || undefined,
      batchIndex: nextBatchIndex(),
    }),
    []
  );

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
                  const merged = Array.from(new Set([...prev.savedCards, ...serverBookmarks.map((b) => b.topicId)]));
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

        // Deep link (docs/riffle-improvements.md §4): if opened from a shared
        // `/?t=<cardId>` link, resolve that topic first, land on it, then release
        // the loader. Mark it seen so the rec feed below dedupes it.
        if (deepLink.cardId) {
          const shared = await fetchSharedTopic(deepLink.cardId);
          if (cancelled) return;
          if (shared) {
            markTopicsSeen([shared]);
            setTopics((prev) => [shared, ...prev.filter((p) => p.id !== shared.id)]);
            setActiveTopic(shared);
            setDeepLinkTopicId(shared.id);
            // If the deck has reached its declared size, mark it complete so no
            // spurious reserved placeholder slots render for the deep-linked topic.
            if (isDeckComplete(shared)) {
              setCompletedFactTopicIds((prev) => (prev.has(shared.id) ? prev : new Set(prev).add(shared.id)));
            }
          }
          setDeepLinkLoading(false);
        }

        const seenIdsList = Array.from(seenCardIdsRef.current);
        const seenTitlesList = Array.from(seenTitlesRef.current);
        // Fresh-feed cache (W1.3): restore the undelivered remainder of the
        // last batch before hitting the server, so a reload never reshuffles.
        let { topics: feedTopics } = {
          topics: drainFeedCache(10),
        };
        if (feedTopics.length < 10) {
          const fetched = await fetchRecommendationFeed(
            seenIdsList,
            10 - feedTopics.length,
            'automatic',
            seenTitlesList,
            getFeedRequestOpts()
          );
          if (cancelled) return;
          feedTopics = [...feedTopics, ...fetched.topics];
        }
        if (feedTopics.length > 0) saveFeedBatch(feedTopics);

        // If cross-session recent history filtered out the entire pool, retry
        // deduplicating only against topics currently in this session's feed.
        if (feedTopics.length === 0 && initialRecentTitles.length > 0) {
          const sessionOnlyTitles = initialWarmTopics.map((t) => t.displayName);
          const retry = await fetchRecommendationFeed(
            seenIdsList,
            10,
            'automatic',
            sessionOnlyTitles,
            getFeedRequestOpts()
          );
          if (cancelled) return;
          feedTopics = retry.topics;
          if (feedTopics.length > 0) saveFeedBatch(feedTopics);
          seenTopicKeysRef.current = new Set(
            initialWarmTopics.flatMap((t) => [normalizeTopicKey(t.displayName), normalizeTopicKey(t.slug)])
          );
          seenTitlesRef.current = new Set(sessionOnlyTitles);
        }

        if (feedTopics.length === 0) return;

        const unseen = feedTopics.filter((t) => {
          const key = normalizeTopicKey(t.displayName);
          const slugKey = normalizeTopicKey(t.slug);
          return !seenTopicKeysRef.current.has(key) && !seenTopicKeysRef.current.has(slugKey);
        });

        if (unseen.length > 0) {
          markTopicsSeen(unseen);
          setTopics((prev) => [...prev, ...unseen]);
        }
      } catch (err) {
        console.warn('Initial recommendation feed prefetch notice:', err);
        setDeepLinkLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [markTopicsSeen, deepLink.cardId, initialRecentTitles, initialWarmTopics, drainFeedCache, getFeedRequestOpts]);

  // Set of saved card IDs for fast lookup
  const savedCardIds = useMemo(() => new Set(userSession.savedCards), [userSession.savedCards]);

  // Save toggle handler with Cloud SQL sync & DCR telemetry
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

  // Vertical progressive loader: pulls a full batch (TARGET_BATCH_SIZE) of unseen topics,
  // topping up across /api/feed -> curated discovery categories -> random historical topics
  // so the user never gets stuck receiving only 1-3 topics between loading screens.
  //
  // Staged delivery: each source is committed to the feed the moment it arrives
  // (and live topics' /api/media/resolve cascade runs in the background), so fast
  // sources show up immediately instead of the whole batch — including the slow
  // per-topic media resolution — gating the first new card.
  const handleLoadMoreTopics = useCallback(async () => {
    if (isFetchingMoreRef.current) return;
    isFetchingMoreRef.current = true;
    setIsLoadingMoreTopics(true);

    const TARGET_BATCH_SIZE = 10;

    try {
      const collected: TopicDirectoryItem[] = [];
      const batchSeenKeys = new Set<string>(seenTopicKeysRef.current);
      const batchSeenTitles = new Set<string>(seenTitlesRef.current);
      const batchSeenIds = new Set<string>(seenCardIdsRef.current);

      const acceptUnseen = (candidates: TopicDirectoryItem[]) => {
        for (const t of candidates) {
          if (collected.length >= TARGET_BATCH_SIZE) break;
          const key = normalizeTopicKey(t.displayName);
          const slugKey = normalizeTopicKey(t.slug);
          if (!key || batchSeenKeys.has(key) || (slugKey && batchSeenKeys.has(slugKey))) {
            continue;
          }
          batchSeenKeys.add(key);
          if (slugKey) batchSeenKeys.add(slugKey);
          batchSeenTitles.add(t.displayName);
          batchSeenIds.add(t.id);
          if (t.cards) {
            t.cards.forEach((c) => {
              if (c.id) batchSeenIds.add(c.id);
            });
          }
          collected.push(t);
        }
      };

      // Commit whatever has been collected so far (only the not-yet-committed
      // slice) so each source appears as soon as it lands.
      let committedCount = 0;
      const commitCollected = () => {
        const fresh = collected.slice(committedCount);
        if (fresh.length === 0) return;
        committedCount = collected.length;
        markTopicsSeen(fresh);
        setTopics((prev) => [...prev, ...fresh]);
        // Cache the batch so a reload restores its undelivered remainder.
        saveFeedBatch(collected);
      };

      // Live topics commit with their Wikipedia lead image first; the
      // /api/media/resolve cascade then runs in the background and, when it
      // lands, we swap in the resolved card (new object refs so React
      // re-renders) and re-serialize the feed cache with the resolved media.
      const resolveMediaInBackground = (stage: TopicDirectoryItem[]) => {
        if (stage.length === 0) return;
        void Promise.allSettled(stage.map((t) => resolveTopicMediaInPlace(t))).then(() => {
          const ids = new Set(stage.map((t) => t.id));
          setTopics((prev) =>
            prev.map((t) =>
              ids.has(t.id)
                ? { ...t, cards: t.cards.map((c, i) => (i === 0 ? { ...c } : c)) }
                : t
            )
          );
          saveFeedBatch(collected);
        });
      };

      // 1. Fresh-feed cache remainder (W1.3): reuse the last batch before
      //    refetching, so back/forward navigation never reshuffles the feed.
      acceptUnseen(drainFeedCache(TARGET_BATCH_SIZE));
      commitCollected();

      // 2. Primary: server recommendation feed pool (media pre-resolved server-side)
      if (collected.length < TARGET_BATCH_SIZE) {
        const { topics: newFeedTopics } = await fetchRecommendationFeed(
          Array.from(batchSeenIds),
          TARGET_BATCH_SIZE,
          'automatic',
          Array.from(batchSeenTitles),
          getFeedRequestOpts()
        );
        acceptUnseen(newFeedTopics);
        commitCollected();
      }

      // 3. Top up from live Wikipedia discovery categories if pool returned fewer than target
      if (collected.length < TARGET_BATCH_SIZE) {
        const needed = TARGET_BATCH_SIZE - collected.length;
        const before = collected.length;
        // resolveMedia: false — commit the topics first, resolve media in the background.
        const discovered = await fetchDiscoveryTopics(needed, batchSeenKeys, { resolveMedia: false });
        acceptUnseen(discovered);
        commitCollected();
        resolveMediaInBackground(collected.slice(before));
      }

      // 4. Secondary top up from random historical Wikipedia topics if still short
      if (collected.length < TARGET_BATCH_SIZE) {
        const needed = TARGET_BATCH_SIZE - collected.length;
        const before = collected.length;
        const randomTopics = await fetchRandomHistoricalTopics(needed, batchSeenKeys, { resolveMedia: false });
        acceptUnseen(randomTopics);
        commitCollected();
        resolveMediaInBackground(collected.slice(before));
      }
    } catch (err) {
      console.warn('Error loading more recommended topics:', err);
    } finally {
      isFetchingMoreRef.current = false;
      setIsLoadingMoreTopics(false);
    }
  }, [markTopicsSeen]);

  // Horizontal progressive loader: fetches extra facts for a topic when swiping right
  const loadingFactTopicIdsRef = useRef<Set<string>>(new Set());
  const completedFactTopicIdsRef = useRef<Set<string>>(new Set());

  const markFactsCompleted = useCallback((topicId: string) => {
    completedFactTopicIdsRef.current.add(topicId);
    setCompletedFactTopicIds((prev) => new Set(prev).add(topicId));
  }, []);

  const handleLoadMoreFactsForTopic = useCallback(async (topicId: string) => {
    if (loadingFactTopicIdsRef.current.has(topicId) || completedFactTopicIdsRef.current.has(topicId)) {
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
                estimatedReadSeconds: getDeckReadSeconds({ cards: updatedCards, featuredQuote: t.featuredQuote }),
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
  }, [topics, markFactsCompleted]);

  // Deck progress reporting (v2 §4.2): persist per-topic slide index.
  // recordFactIndex returns the same reference when unchanged, so repeated
  // reports of the same index never trigger a re-render.
  const handleFactIndexChange = useCallback((topicId: string, index: number, total: number) => {
    setProgressMap((prev) => recordFactIndex(prev, topicId, index, total));
  }, []);

  const handleFactIndexFor = useCallback(
    (topicId: string) => {
      // Deep link (docs/riffle-improvements.md §4): land on the shared card.
      if (deepLinkTopicId && topicId === deepLinkTopicId) return deepLink.cardIndex;
      return resumeIndexFor(topicId, progressMap);
    },
    [deepLinkTopicId, deepLink, progressMap]
  );

  // Related-topics graph (docs/riffle-improvements.md §3): resolve a
  // related title (summary card chip) into a scrollable live topic.
  const handleRelatedTopicClick = useCallback(async (title: string) => {
    const key = normalizeTopicKey(title);
    if (seenTopicKeysRef.current.has(key)) return;
    const related = await fetchRelatedTopic(title);
    if (!related) return;
    const rKey = normalizeTopicKey(related.displayName);
    const rSlugKey = normalizeTopicKey(related.slug);
    if (seenTopicKeysRef.current.has(rKey) || seenTopicKeysRef.current.has(rSlugKey)) return;
    markTopicsSeen([related]);
    setTopics((prev) => [...prev, related]);
  }, [markTopicsSeen]);

  const handleActiveTopicChange = useCallback((topic: TopicDirectoryItem) => {
    // Skipped-topic classification (W1.2): classify the topic the user is
    // LEAVING. Skipped = hook card only (lastIndex <= 1), not completed,
    // not saved, no feedback vote.
    const prev = activeTopicRef.current;
    if (prev && prev.id !== topic.id) {
      const canonicalId = prev.cardId ?? prev.cards[0]?.id ?? prev.id;
      const cls = classifyTopicExit(progressMapRef.current, prev.id, {
        isSaved: savedCardIds.has(canonicalId),
        hasFeedback: hasFeedbackVote(canonicalId),
      });
      if (cls === 'skipped') {
        setProgressMap((m) => recordSkip(m, prev.id));
        // W3.1: pool-attributed skip outcome (metadata.pool is attached
        // automatically from the feed batch registry).
        telemetryQueue.recordTopicSkip(canonicalId, prev.id);
      }
    }
    if (!firstTopicIdRef.current) firstTopicIdRef.current = topic.id;
    noteTopicViewed();
    setActiveTopic(topic);
    recordRecentTopicTitle(topic.displayName);
  }, [savedCardIds]);

  // Replacement media for a reported card (docs/media-reporting.md): the
  // server cascade resolved a new asset for a card the user reported. Merge
  // it into topics state so the deck rebuilds with live media instead of
  // staying text-dominant. `cardId` is the DECK card id — modularized fact
  // continuations carry a `_part_N` suffix, so map back to the source card.
  const handleMediaReplaced = useCallback((topicId: string, cardId: string, media: ReplacementMedia) => {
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
        // Hook card media IS the topic's lead asset — keep header fields in
        // sync (mirrors wikipediaService.resolveTopicMediaInPlace).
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
  }, []);

  // Help overlay open (W1.5) — from TopicRow swipe/drag on a first card.
  const handleOpenHelp = useCallback(() => setHelpOpen(true), []);
  const handleCloseHelp = useCallback(() => setHelpOpen(false), []);

  return (
    <main className="relative w-full h-[100dvh] bg-[#F7F5EE] flex items-center justify-center overflow-hidden">
      {/* Keyboard/screen-reader access to the help overlay (W1.5): a real,
          focusable control that is visually hidden. */}
      {flags.helpGesture && (
        <button type="button" className="sr-only" onClick={handleOpenHelp}>
          How Riffle works
        </button>
      )}
      <HelpOverlay open={helpOpen} onClose={handleCloseHelp} />
      {deepLinkLoading ? (
        // Resolving a shared `/?t=` link — show a lightweight loader so the user
        // lands directly on the shared topic (no intro / seed-topic flash).
        <div className="w-full h-full max-w-2xl bg-[#F7F5EE] md:shadow-2xl md:border-x md:border-[#10231A]/10 relative flex items-center justify-center">
          <div className="flex flex-col items-center gap-3 text-[#5B6B61]">
            <div className="w-8 h-8 border-2 border-[#CFE8D5] border-t-[#1F7A4D] rounded-full animate-spin" />
            <span className="text-[12px] font-mono font-medium uppercase tracking-[0.14em]">Loading…</span>
          </div>
        </div>
      ) : (
        /* Centered Feed Column with Desktop Breathing Room */
        <div className="w-full h-full max-w-2xl bg-[#F7F5EE] md:shadow-2xl md:border-x md:border-[#10231A]/10 relative">
          <FeedContainer
            topics={topics}
            showIntro={introVisible}
            savedCardIds={savedCardIds}
            onSaveToggle={handleSaveToggle}
            onLoadMoreTopics={handleLoadMoreTopics}
            onLoadMoreFactsForTopic={handleLoadMoreFactsForTopic}
            onActiveTopicChange={handleActiveTopicChange}
            isLoadingMoreTopics={isLoadingMoreTopics}
            completedFactTopicIds={completedFactTopicIds}
            onActiveFactIndexChange={handleFactIndexChange}
            initialFactIndexFor={handleFactIndexFor}
            onRelatedTopicClick={handleRelatedTopicClick}
            initialTopicId={deepLinkTopicId ?? undefined}
            onMediaReplaced={handleMediaReplaced}
            onIntroSeen={() => markIntroSeen()}
            onOpenHelp={handleOpenHelp}
            tipsEnabled={flags.tips}
            isFirstTopicOfSession={activeTopic ? activeTopic.id === firstTopicIdRef.current : false}
            repeatVisitCount={repeatVisitCountRef.current}
          />
        </div>
      )}
    </main>
  );
}
