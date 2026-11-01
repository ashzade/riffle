import React, { useState, useCallback, useMemo, useEffect, useRef } from 'react';
import { FeedCard, TopicDirectoryItem, UserSession } from './types';
import { SEED_TOPICS } from './data/seedTopics';
import { searchWikipediaTopics, fetchAdditionalFacts, fetchRandomHistoricalTopics, fetchDiscoveryTopics } from './services/wikipediaService';
import { shuffleDiscoveryFeed } from './services/curationEngine';
import { getOrCreateUserSession, saveUserSession } from './services/telemetryService';
import { fetchRecommendationFeed } from './services/feedService';
import { FeedContainer } from './components/FeedContainer';
import { SearchDrawer } from './components/SearchDrawer';
import { ArticleModal } from './components/ArticleModal';

export default function App() {
  const [userSession, setUserSession] = useState<UserSession>(getOrCreateUserSession);

  // Initialize with a freshly shuffled discovery feed baseline
  const [topics, setTopics] = useState<TopicDirectoryItem[]>(() => shuffleDiscoveryFeed(SEED_TOPICS));
  const [activeTopic, setActiveTopic] = useState<TopicDirectoryItem>(topics[0]);
  const [isSearching, setIsSearching] = useState(false);
  const [isDrawerOpen, setIsDrawerOpen] = useState(false);
  const [selectedDeepDiveCard, setSelectedDeepDiveCard] = useState<FeedCard | null>(null);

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

  // Save toggle handler
  const handleSaveToggle = useCallback((cardId: string) => {
    setUserSession((prev) => {
      const nextSaved = prev.savedCards.includes(cardId)
        ? prev.savedCards.filter((id) => id !== cardId)
        : [...prev.savedCards, cardId];

      const updated: UserSession = {
        ...prev,
        savedCards: nextSaved,
      };
      saveUserSession(updated);
      return updated;
    });
  }, []);

  // Vertical progressive loader: calls backend /api/feed passing seenIds to receive
  // deduplicated recommendation items matching the 5-slot matrix & category multiplexing
  const handleLoadMoreTopics = useCallback(async () => {
    if (isFetchingMoreRef.current) return;
    isFetchingMoreRef.current = true;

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
      }
    } catch (err) {
      console.warn('Error loading more recommended topics:', err);
    } finally {
      isFetchingMoreRef.current = false;
    }
  }, [markTopicsSeen]);

  // Horizontal progressive loader: fetches extra facts for a topic when swiping right
  const handleLoadMoreFactsForTopic = useCallback(async (topicId: string) => {
    const targetTopic = topics.find((t) => t.id === topicId);
    if (!targetTopic || targetTopic.cards.length >= 8) return;

    const extraFacts = await fetchAdditionalFacts(targetTopic);
    if (extraFacts.length > 0) {
      setTopics((prev) =>
        prev.map((t) => {
          if (t.id === topicId) {
            return {
              ...t,
              cards: [...t.cards, ...extraFacts],
            };
          }
          return t;
        })
      );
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

  // Branch off from deep dive modal
  const handleBranchOff = useCallback(async (slug: string) => {
    setIsSearching(true);
    const results = await searchWikipediaTopics(slug);
    setIsSearching(false);
    if (results.length > 0) {
      const newTopic = results[0];
      markTopicsSeen([newTopic]);
      setTopics((prev) => [newTopic, ...prev.filter((p) => p.slug !== newTopic.slug)]);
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
          onOpenDeepDive={setSelectedDeepDiveCard}
          onOpenMenu={() => setIsDrawerOpen(true)}
          onOpenSearch={() => setIsDrawerOpen(true)}
          onLoadMoreTopics={handleLoadMoreTopics}
          onLoadMoreFactsForTopic={handleLoadMoreFactsForTopic}
          onActiveTopicChange={setActiveTopic}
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
        onSelectSavedCard={setSelectedDeepDiveCard}
        onSearchQuery={handleSearchQuery}
        isSearching={isSearching}
      />

      {/* Deep-Dive Full Encyclopedic Article Modal */}
      <ArticleModal
        card={selectedDeepDiveCard}
        isOpen={Boolean(selectedDeepDiveCard)}
        onClose={() => setSelectedDeepDiveCard(null)}
        isSaved={selectedDeepDiveCard ? savedCardIds.has(selectedDeepDiveCard.id) : false}
        onSaveToggle={handleSaveToggle}
        onBranchOff={handleBranchOff}
      />
    </main>
  );
}
