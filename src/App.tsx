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
import { fetchRecommendationFeed, fetchSharedTopic } from './services/feedService';
import { FeedContainer } from './components/FeedContainer';
import {
  loadProgress,
  recordFactIndex,
  resumeIndexFor,
  loadRecentTopicTitles,
  recordRecentTopicTitle,
  ProgressMap,
} from './services/topicProgress';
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

  const isFetchingMoreRef = useRef(false);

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
        let { topics: feedTopics } = await fetchRecommendationFeed(seenIdsList, 10, 'automatic', seenTitlesList);
        if (cancelled) return;

        // If cross-session recent history filtered out the entire pool, retry
        // deduplicating only against topics currently in this session's feed.
        if (feedTopics.length === 0 && initialRecentTitles.length > 0) {
          const sessionOnlyTitles = initialWarmTopics.map((t) => t.displayName);
          const retry = await fetchRecommendationFeed(seenIdsList, 10, 'automatic', sessionOnlyTitles);
          if (cancelled) return;
          feedTopics = retry.topics;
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
  }, [markTopicsSeen, deepLink.cardId, initialRecentTitles, initialWarmTopics]);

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

      // 1. Primary: server recommendation feed pool
      const { topics: newFeedTopics } = await fetchRecommendationFeed(
        Array.from(batchSeenIds),
        TARGET_BATCH_SIZE,
        'automatic',
        Array.from(batchSeenTitles)
      );
      acceptUnseen(newFeedTopics);

      // 2. Top up from live Wikipedia discovery categories if pool returned fewer than target
      if (collected.length < TARGET_BATCH_SIZE) {
        const needed = TARGET_BATCH_SIZE - collected.length;
        const discovered = await fetchDiscoveryTopics(needed, batchSeenKeys);
        acceptUnseen(discovered);
      }

      // 3. Secondary top up from random historical Wikipedia topics if still short
      if (collected.length < TARGET_BATCH_SIZE) {
        const needed = TARGET_BATCH_SIZE - collected.length;
        const randomTopics = await fetchRandomHistoricalTopics(needed, batchSeenKeys);
        acceptUnseen(randomTopics);
      }

      if (collected.length > 0) {
        markTopicsSeen(collected);
        setTopics((prev) => [...prev, ...collected]);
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
    setActiveTopic(topic);
    recordRecentTopicTitle(topic.displayName);
  }, []);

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

  return (
    <main className="relative w-full h-[100dvh] bg-[#F7F5EE] flex items-center justify-center overflow-hidden">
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
          />
        </div>
      )}
    </main>
  );
}
