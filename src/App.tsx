import React, { useState, useCallback, useMemo, useEffect, useRef } from 'react';
import { FeedCard, TopicDirectoryItem, UserSession } from './types';
import { SEED_TOPICS } from './data/seedTopics';
import { searchWikipediaTopics, fetchAdditionalFacts, fetchRandomHistoricalTopics, fetchDiscoveryTopics } from './services/wikipediaService';
import { shuffleDiscoveryFeed } from './services/curationEngine';
import {
  getOrCreateUserSession,
  saveUserSession,
  initDeviceHandshake,
  getDeviceId,
  telemetryQueue,
} from './services/telemetryService';
import { fetchRecommendationFeed } from './services/feedService';
import { FeedContainer } from './components/FeedContainer';
import { SearchDrawer } from './components/SearchDrawer';

export default function App() {
  const [userSession, setUserSession] = useState<UserSession>(getOrCreateUserSession);

  // Initialize with a freshly shuffled discovery feed baseline
  const [topics, setTopics] = useState<TopicDirectoryItem[]>(() => shuffleDiscoveryFeed(SEED_TOPICS));
  const [activeTopic, setActiveTopic] = useState<TopicDirectoryItem>(topics[0]);
  const [isSearching, setIsSearching] = useState(false);
  const [isDrawerOpen, setIsDrawerOpen] = useState(false);
  const [isLoadingMoreTopics, setIsLoadingMoreTopics] = useState(false);
  const [loadingFactTopicIds, setLoadingFactTopicIds] = useState<Set<string>>(new Set());

  const isFetchingMoreRef = useRef(false);

  // Card IDs tracked locally for recommendation engine deduplication (seenIds in docs/feed.md §3.4)
  const seenCardIdsRef = useRef<Set<string>>(new Set(SEED_TOPICS.map((t) => t.cards[0]?.id || t.id)));
  const seenTopicSlugsRef = useRef<Set<string>>(new Set(SEED_TOPICS.map((t) => t.slug)));

  const markTopicsSeen = useCallback((newTopics: TopicDirectoryItem[]) => {
    newTopics.forEach((t) => {
      seenTopicSlugsRef.current.add(t.slug);
      if (t.cards[0]?.id) {
        seenCardIdsRef.current.add(t.cards[0].id);
      }
    });
  }, []);

  // Initialize auto-authentication layer (PRD § 2 & § 3.1) and load server-synced bookmarks
  useEffect(() => {
    (async () => {
      try {
        const { deviceId } = await initDeviceHandshake();
        if (deviceId) {
          const res = await fetch(`/api/bookmarks?deviceId=${encodeURIComponent(deviceId)}`);
          if (res.ok) {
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
    })();
  }, []);

  // Initial load from the persistent recommendation feed engine (/api/feed)
  // Populates Slots 1-5 (The Hook Zone) & Slot 6+ (Discovery Zone multiplexing)
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const { topics: feedTopics } = await fetchRecommendationFeed([], 10);
        if (cancelled || feedTopics.length === 0) return;

        // Populate seen set with newly received recommendation card IDs
        feedTopics.forEach((t) => {
          seenTopicSlugsRef.current.add(t.slug);
          if (t.cards[0]?.id) seenCardIdsRef.current.add(t.cards[0].id);
        });

        setTopics(feedTopics);
        setActiveTopic(feedTopics[0]);
      } catch (err) {
        console.warn('Recommendation feed initial fetch failed, using seed baseline:', err);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Set of saved card IDs for fast lookup
  const savedCardIds = useMemo(() => new Set(userSession.savedCards), [userSession.savedCards]);

  // All cards across topics for bookmark retrieval
  const allCards = useMemo(() => {
    return topics.flatMap((t) => t.cards);
  }, [topics]);

  const savedCardObjects = useMemo(() => {
    return allCards.filter((c) => savedCardIds.has(c.id));
  }, [allCards, savedCardIds]);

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

  // Vertical progressive loader: calls backend /api/feed passing seenIds to receive
  // deduplicated recommendation items matching the 5-slot matrix & category multiplexing
  const handleLoadMoreTopics = useCallback(async () => {
    if (isFetchingMoreRef.current) return;
    isFetchingMoreRef.current = true;
    setIsLoadingMoreTopics(true);

    try {
      const seenIdsList = Array.from(seenCardIdsRef.current);
      const { topics: newFeedTopics } = await fetchRecommendationFeed(seenIdsList, 8);

      const unseen = newFeedTopics.filter((t) => !seenTopicSlugsRef.current.has(t.slug));

      if (unseen.length > 0) {
        markTopicsSeen(unseen);
        setTopics((prev) => [...prev, ...unseen]);
        return;
      }

      // Fallback: if server pool has no unseen topics, query live discovery categories
      const discovered = await fetchDiscoveryTopics(6);
      const unseenDiscovered = discovered.filter((t) => !seenTopicSlugsRef.current.has(t.slug));
      if (unseenDiscovered.length > 0) {
        markTopicsSeen(unseenDiscovered);
        setTopics((prev) => [...prev, ...unseenDiscovered]);
        return;
      }

      // Secondary fallback to random historical topics
      const randomTopics = await fetchRandomHistoricalTopics(4);
      const unseenRandom = randomTopics.filter((t) => !seenTopicSlugsRef.current.has(t.slug));
      if (unseenRandom.length > 0) {
        markTopicsSeen(unseenRandom);
        setTopics((prev) => [...prev, ...unseenRandom]);
        return;
      }

      // If all candidate pools are seen, recycle and reshuffle topics with fresh session keys
      const recycled = shuffleDiscoveryFeed(SEED_TOPICS).map((t, i) => ({
        ...t,
        id: `${t.id}_rec_${Date.now()}_${i}`,
        cards: t.cards.map((c, ci) => ({
          ...c,
          id: `${c.id}_rec_${Date.now()}_${ci}`,
        })),
      }));
      setTopics((prev) => [...prev, ...recycled]);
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

  const handleLoadMoreFactsForTopic = useCallback(async (topicId: string) => {
    if (loadingFactTopicIdsRef.current.has(topicId) || completedFactTopicIdsRef.current.has(topicId)) {
      return;
    }

    const targetTopic = topics.find((t) => t.id === topicId);
    if (!targetTopic) return;

    loadingFactTopicIdsRef.current.add(topicId);
    setLoadingFactTopicIds((prev) => new Set([...prev, topicId]));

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
                completedFactTopicIdsRef.current.add(topicId);
                return t;
              }

              return {
                ...t,
                cards: [...t.cards, ...uniqueExtra],
              };
            }
            return t;
          })
        );
      } else {
        completedFactTopicIdsRef.current.add(topicId);
      }
    } finally {
      loadingFactTopicIdsRef.current.delete(topicId);
      setLoadingFactTopicIds((prev) => {
        const next = new Set(prev);
        next.delete(topicId);
        return next;
      });
    }
  }, [topics]);

  // Select topic from search drawer
  const handleSelectTopic = useCallback((topic: TopicDirectoryItem) => {
    setActiveTopic(topic);
    // Bring topic to top of view
    setTopics((prev) => {
      const remaining = prev.filter((t) => t.id !== topic.id);
      return [topic, ...remaining];
    });
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);

  // Selecting a saved card navigates to the topic that contains it
  const handleSelectSavedCard = useCallback((card: FeedCard) => {
    const topic = topics.find((t) => t.cards.some((c) => c.id === card.id));
    if (topic) handleSelectTopic(topic);
  }, [topics, handleSelectTopic]);

  // Search query handler
  const handleSearchQuery = useCallback(async (query: string) => {
    setIsSearching(true);
    const results = await searchWikipediaTopics(query);
    setIsSearching(false);
    if (results.length > 0) {
      markTopicsSeen(results);
      setTopics((prev) => {
        const existingSlugs = new Set(prev.map((p) => p.slug));
        const newOnes = results.filter((r) => !existingSlugs.has(r.slug));
        return [...newOnes, ...prev];
      });
    }
  }, [markTopicsSeen]);

  return (
    <main className="relative w-full h-[100dvh] bg-[#FBFBFB] flex items-center justify-center overflow-hidden">
      {/* Centered Feed Column with Desktop Breathing Room */}
      <div className="w-full h-full max-w-2xl bg-white md:shadow-2xl md:border-x md:border-neutral-200/90 relative">
        <FeedContainer
          topics={topics}
          savedCardIds={savedCardIds}
          onSaveToggle={handleSaveToggle}
          onOpenMenu={() => setIsDrawerOpen(true)}
          onOpenSearch={() => setIsDrawerOpen(true)}
          onLoadMoreTopics={handleLoadMoreTopics}
          onLoadMoreFactsForTopic={handleLoadMoreFactsForTopic}
          onActiveTopicChange={setActiveTopic}
          isLoadingMoreTopics={isLoadingMoreTopics}
          loadingFactTopicIds={loadingFactTopicIds}
        />
      </div>

      {/* Slide-over Search & Topic Console Drawer */}
      <SearchDrawer
        isOpen={isDrawerOpen}
        onClose={() => setIsDrawerOpen(false)}
        topics={topics}
        userSession={userSession}
        savedCards={savedCardObjects}
        onSelectTopic={handleSelectTopic}
        onSelectSavedCard={handleSelectSavedCard}
        onSearchQuery={handleSearchQuery}
        isSearching={isSearching}
      />
    </main>
  );
}
