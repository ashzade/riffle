import React, { useState, useCallback, useMemo, useEffect, useRef } from 'react';
import { FeedCard, TopicDirectoryItem, UserSession } from './types';
import { SEED_TOPICS } from './data/seedTopics';
import { searchWikipediaTopics, fetchAdditionalFacts, fetchRandomHistoricalTopics, fetchDiscoveryTopics, filterTangibleTopics } from './services/wikipediaService';
import { shuffleDiscoveryFeed } from './services/curationEngine';
import { getOrCreateUserSession, saveUserSession } from './services/telemetryService';
import { FeedContainer } from './components/FeedContainer';
import { SearchDrawer } from './components/SearchDrawer';
import { ArticleModal } from './components/ArticleModal';

export default function App() {
  const [userSession, setUserSession] = useState<UserSession>(getOrCreateUserSession);

  // Initialize with a freshly shuffled discovery feed on every session reload
  const [topics, setTopics] = useState<TopicDirectoryItem[]>(() => shuffleDiscoveryFeed(SEED_TOPICS));
  const [activeTopic, setActiveTopic] = useState<TopicDirectoryItem>(topics[0]);
  const [isSearching, setIsSearching] = useState(false);
  const [isDrawerOpen, setIsDrawerOpen] = useState(false);
  const [selectedDeepDiveCard, setSelectedDeepDiveCard] = useState<FeedCard | null>(null);

  const isFetchingMoreRef = useRef(false);

  // Slugs already present in the feed, so "load more" never repeats topics
  const seenTopicSlugsRef = useRef<Set<string>>(new Set(SEED_TOPICS.map((t) => t.slug)));

  const markTopicsSeen = useCallback((newTopics: TopicDirectoryItem[]) => {
    newTopics.forEach((t) => seenTopicSlugsRef.current.add(t.slug));
  }, []);

  // Initial live blend: pull a few discovery-category topics on mount so the
  // feed is fresh AND narrative-group-driven from the first scroll, not
  // just the static seed library.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const initialLive = await fetchDiscoveryTopics(3);
        const unseen = initialLive.filter((t) => !seenTopicSlugsRef.current.has(t.slug));
        if (cancelled || unseen.length === 0) return;
        markTopicsSeen(unseen);
        setTopics((prev) => [...prev, ...unseen]);
      } catch (err) {
        console.warn('Initial discovery blend failed:', err);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [markTopicsSeen]);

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

  // Vertical progressive loader: dynamically injects live discovery topics.
  // Primary path walks the 16 MediaWiki categories (rotating through their
  // four narrative groups); falls back to Wikipedia's random summary endpoint
  // if a batch yields nothing (e.g. proxy blocked and direct fetch failed).
  // Only topics not already shown in the feed are appended (seed slugs are
  // seeded into seenTopicSlugsRef at first load, so the feed never repeats).
  const handleLoadMoreTopics = useCallback(async () => {
    if (isFetchingMoreRef.current) return;
    isFetchingMoreRef.current = true;

    try {
      const discovered = await fetchDiscoveryTopics(6);
      const unseenTopics = discovered.filter(
        (t) => !seenTopicSlugsRef.current.has(t.slug)
      );

      if (unseenTopics.length > 0) {
        markTopicsSeen(unseenTopics);
        setTopics((prev) => [...prev, ...unseenTopics]);
        return;
      }

      // Discovery came up empty for this batch — fall back to random topics
      const randomTopics = await fetchRandomHistoricalTopics(4);
      const unseenRandom = randomTopics.filter(
        (t) => !seenTopicSlugsRef.current.has(t.slug)
      );
      if (unseenRandom.length > 0) {
        markTopicsSeen(unseenRandom);
        setTopics((prev) => [...prev, ...unseenRandom]);
      }
    } catch (err) {
      console.warn('Error loading more topics:', err);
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
