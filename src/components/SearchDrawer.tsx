import React, { useState } from 'react';
import { X, Search, Bookmark, Sparkles, TrendingUp, Compass, ArrowRight, ShieldCheck, CheckCircle2 } from 'lucide-react';
import { TopicDirectoryItem, UserSession, FeedCard } from '../types';
import { auth, googleAuthProvider } from '../lib/firebase';
import { signInWithPopup } from '@firebase/auth';
import { getDeviceId } from '../services/telemetryService';

interface SearchDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  topics: TopicDirectoryItem[];
  userSession: UserSession;
  savedCards: FeedCard[];
  onSelectTopic: (topic: TopicDirectoryItem) => void;
  onSelectSavedCard: (card: FeedCard) => void;
  onSearchQuery: (query: string) => void;
  isSearching: boolean;
}

export const SearchDrawer: React.FC<SearchDrawerProps> = ({
  isOpen,
  onClose,
  topics,
  userSession,
  savedCards,
  onSelectTopic,
  onSelectSavedCard,
  onSearchQuery,
  isSearching,
}) => {
  const [activeTab, setActiveTab] = useState<'topics' | 'saved'>('topics');
  const [selectedCategory, setSelectedCategory] = useState<string>('All');
  const [searchVal, setSearchVal] = useState('');
  const [authUser, setAuthUser] = useState<{ email: string | null } | null>(null);
  const [isEscalating, setIsEscalating] = useState(false);

  if (!isOpen) return null;

  const handleGoogleSignIn = async () => {
    setIsEscalating(true);
    try {
      const cred = await signInWithPopup(auth, googleAuthProvider);
      const idToken = await cred.user.getIdToken();
      const deviceId = getDeviceId();

      const res = await fetch('/api/auth/escalate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ deviceId, idToken }),
      });

      if (res.ok) {
        setAuthUser({ email: cred.user.email });
      }
    } catch (err) {
      console.warn('OAuth escalation notice:', err);
    } finally {
      setIsEscalating(false);
    }
  };


  const categories = React.useMemo(() => {
    const set = new Set<string>();
    topics.forEach((t) => {
      if (t.category) set.add(t.category);
    });
    return ['All', ...Array.from(set)];
  }, [topics]);

  const filteredTopics = topics.filter((t) => {
    const matchesCat = selectedCategory === 'All' || t.category === selectedCategory;
    const matchesSearch = !searchVal.trim() || 
      t.displayName.toLowerCase().includes(searchVal.toLowerCase()) ||
      t.searchQueries.some(q => q.toLowerCase().includes(searchVal.toLowerCase()));
    return matchesCat && matchesSearch;
  });

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (searchVal.trim()) {
      onSearchQuery(searchVal.trim());
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex justify-start bg-black/40 backdrop-blur-xs transition-opacity">
      <div
        className="relative w-full max-w-md bg-white h-full shadow-2xl border-r border-neutral-200 flex flex-col overflow-hidden animate-in slide-in-from-left duration-300"
        role="dialog"
      >
        {/* Drawer Header */}
        <div className="p-5 border-b border-neutral-100 bg-[#FAFAFA] flex items-center justify-between shrink-0">
          <div>
            <div className="text-xl font-medium font-display tracking-tight text-neutral-950">
              SmartScroll Console
            </div>
            <div className="text-xs font-mono text-neutral-400 mt-0.5 flex items-center gap-1.5 flex-wrap">
              <span className="w-2 h-2 rounded-full bg-emerald-500"></span>
              <span>{authUser?.email || userSession.pseudonym}</span>
              <span className="text-neutral-300">·</span>
              <span className="text-[10px] text-emerald-600 font-medium tracking-wider uppercase">Cloud SQL Sync</span>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {!authUser && (
              <button
                onClick={handleGoogleSignIn}
                disabled={isEscalating}
                className="px-2.5 py-1 text-[11px] font-medium bg-neutral-900 text-white hover:bg-neutral-800 rounded-full cursor-pointer transition-colors"
                title="Sync reading list across devices with Google OAuth"
              >
                {isEscalating ? 'Syncing...' : 'Sign in'}
              </button>
            )}
            {authUser && (
              <span className="inline-flex items-center gap-1 text-[11px] text-emerald-600 font-medium">
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>Synced</span>
              </span>
            )}
            <button
              onClick={onClose}
              className="w-9 h-9 flex items-center justify-center rounded-full hover:bg-neutral-200 text-neutral-500 hover:text-neutral-900 transition-colors cursor-pointer"
              aria-label="Close drawer"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Search Bar */}
        <div className="p-4 border-b border-neutral-100 shrink-0">
          <form onSubmit={handleSearchSubmit} className="relative">
            <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-neutral-400" />
            <input
              type="text"
              value={searchVal}
              onChange={(e) => {
                setSearchVal(e.target.value);
                if (e.target.value.length > 2) {
                  onSearchQuery(e.target.value);
                }
              }}
              placeholder="Search history, science & anomalies..."
              className="w-full pl-10 pr-4 py-2.5 bg-neutral-100 hover:bg-neutral-100/80 focus:bg-white text-sm text-neutral-900 placeholder-neutral-400 rounded-full border border-transparent focus:border-neutral-900 focus:outline-hidden transition-all"
            />
            {isSearching && (
              <span className="absolute right-3.5 top-1/2 -translate-y-1/2 text-xs font-mono text-neutral-400">
                Searching...
              </span>
            )}
          </form>
        </div>

        {/* Tab Switcher: Topics vs Bookmarks */}
        <div className="flex items-center border-b border-neutral-100 px-4 bg-[#FBFBFB] shrink-0">
          <button
            onClick={() => setActiveTab('topics')}
            className={`py-3 px-4 text-xs font-semibold uppercase tracking-wider border-b-2 transition-colors cursor-pointer ${
              activeTab === 'topics'
                ? 'border-neutral-900 text-neutral-900'
                : 'border-transparent text-neutral-400 hover:text-neutral-700'
            }`}
          >
            Trending Directory ({topics.length})
          </button>
          <button
            onClick={() => setActiveTab('saved')}
            className={`py-3 px-4 text-xs font-semibold uppercase tracking-wider border-b-2 transition-colors cursor-pointer flex items-center gap-1.5 ${
              activeTab === 'saved'
                ? 'border-neutral-900 text-neutral-900'
                : 'border-transparent text-neutral-400 hover:text-neutral-700'
            }`}
          >
            <Bookmark className="w-3.5 h-3.5" />
            <span>Saved ({userSession.savedCards.length})</span>
          </button>
        </div>

        {/* Main Content Area */}
        {activeTab === 'topics' ? (
          <div className="flex-1 overflow-y-auto p-4 space-y-4">
            {/* Category Filter Horizontal Rail */}
            <div className="flex items-center gap-1.5 overflow-x-auto pb-2 no-scrollbar">
              {categories.map((cat) => (
                <button
                  key={cat}
                  onClick={() => setSelectedCategory(cat)}
                  className={`px-3 py-1.5 rounded-full text-[11px] font-medium tracking-wide whitespace-nowrap transition-colors cursor-pointer ${
                    selectedCategory === cat
                      ? 'bg-neutral-950 text-white'
                      : 'bg-neutral-100 text-neutral-600 hover:bg-neutral-200'
                  }`}
                >
                  {cat}
                </button>
              ))}
            </div>

            {/* Topic List */}
            <div className="space-y-2">
              {filteredTopics.map((topic) => (
                <button
                  key={topic.id}
                  onClick={() => {
                    onSelectTopic(topic);
                    onClose();
                  }}
                  className="w-full text-left p-3.5 rounded-2xl border border-neutral-200/80 hover:border-neutral-950 bg-white hover:bg-neutral-50/80 transition-all group cursor-pointer flex items-start justify-between gap-3"
                >
                  <div className="space-y-1">
                    <div className="text-[10px] font-mono uppercase tracking-wider text-neutral-400">
                      {topic.category}
                    </div>
                    <div className="text-sm font-medium font-display text-neutral-900 group-hover:text-neutral-950">
                      {topic.displayName}
                    </div>
                    <p className="text-xs text-neutral-500 line-clamp-1">
                      {topic.featuredQuote}
                    </p>
                    <div className="flex items-center gap-2 text-[10px] font-mono text-neutral-400 pt-1">
                      <span className="flex items-center gap-1 text-emerald-700">
                        <TrendingUp className="w-3 h-3" />
                        <span>Vel: {topic.rollingAttentionVelocity}</span>
                      </span>
                      <span>·</span>
                      <span>{topic.articleWordCount} words</span>
                    </div>
                  </div>

                  <ArrowRight className="w-4 h-4 text-neutral-300 group-hover:text-neutral-900 group-hover:translate-x-0.5 transition-all shrink-0 mt-2" />
                </button>
              ))}
            </div>
          </div>
        ) : (
          <div className="flex-1 overflow-y-auto p-4 space-y-3">
            {savedCards.length === 0 ? (
              <div className="h-64 flex flex-col items-center justify-center text-center p-6 text-neutral-400">
                <Bookmark className="w-8 h-8 mb-2 stroke-1 text-neutral-300" />
                <div className="text-sm font-medium text-neutral-600">No saved cards yet</div>
                <div className="text-xs text-neutral-400 mt-1">
                  Tap the bookmark icon on any narrative or statement card to save it to your session archive.
                </div>
              </div>
            ) : (
              savedCards.map((card) => (
                <div
                  key={card.id}
                  onClick={() => {
                    onSelectSavedCard(card);
                    onClose();
                  }}
                  className="p-3.5 rounded-2xl border border-neutral-200 bg-white hover:border-neutral-950 transition-all cursor-pointer space-y-1"
                >
                  <div className="text-[10px] font-mono uppercase tracking-wider text-neutral-400">
                    {card.focusTag}
                  </div>
                  <div className="text-sm font-medium text-neutral-900">
                    {card.title}
                  </div>
                  <p className="text-xs text-neutral-500 line-clamp-2">
                    {card.extractText}
                  </p>
                </div>
              ))
            )}
          </div>
        )}

        {/* Footer Curatorial Trust Badge */}
        <div className="p-4 border-t border-neutral-100 bg-[#FAFAFA] text-xs font-mono text-neutral-400 flex items-center justify-between shrink-0">
          <div className="flex items-center gap-1.5 text-neutral-600">
            <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" />
            <span>Verbatim Wikipedia Extract</span>
          </div>
          <span>CC-BY-SA 3.0</span>
        </div>
      </div>
    </div>
  );
};
