import React from 'react';
import { ExternalLink } from 'lucide-react';
import { TopicDirectoryItem } from '../types';

interface TopicHeaderProps {
  topic: TopicDirectoryItem;
  /** Active slide index within the deck (0-based) */
  factIndex: number;
  /** Total slides in the deck */
  factTotal: number;
  onWikiClick: () => void;
}

/**
 * Persistent top header (docs/smartscroll-v2.md §4.1):
 * category tag pill + topic title + save/bookmark toggle + deck progress bar.
 * Docked above the snap feed; content cross-fades on topic change with zero
 * layout shift.
 */
export const TopicHeader: React.FC<TopicHeaderProps> = ({
  topic,
  factIndex,
  factTotal,
  onWikiClick,
}) => {
  const progress = factTotal > 0 ? Math.min(1, (factIndex + 1) / factTotal) : 0;
  const sourceLabel = topic.sourceLabel || 'Wiki';

  return (
    <header className="shrink-0 z-40 bg-white/95 backdrop-blur-md border-b border-neutral-200/90 px-4 sm:px-6 pt-3 pb-2.5 select-none">
      <div className="max-w-xl mx-auto w-full">
        <div className="flex items-center gap-3">
          {/* Category Tag Pill */}
          <span
            className="px-2.5 py-1 rounded-full border border-neutral-300 text-[10px] font-mono uppercase tracking-widest text-neutral-700 shrink-0"
            title={topic.category}
          >
            {topic.category}
          </span>

          {/* Topic Title */}
          <h2
            className="flex-1 min-w-0 truncate text-sm font-display text-neutral-950"
            title={topic.displayName}
          >
            {topic.displayName}
          </h2>

          {/* Source link (label matches the card's actual source) */}
          <button
            onClick={onWikiClick}
            className="ml-auto inline-flex items-center gap-1 px-2.5 py-1.5 rounded-full border border-neutral-200 hover:border-neutral-900 bg-white/90 hover:bg-white text-[10px] font-mono uppercase tracking-wider text-neutral-800 hover:text-neutral-950 transition-colors cursor-pointer shrink-0 shadow-xs active:scale-95"
            title={`Read full article on ${sourceLabel}`}
            aria-label={`Read full article on ${sourceLabel}`}
          >
            <span>{sourceLabel}</span>
            <ExternalLink className="w-3 h-3" />
          </button>
        </div>

        {/* Deck progress bar */}
        <div className="mt-2 h-0.5 bg-neutral-200 rounded-full overflow-hidden">
          <div
            className="h-full bg-neutral-900 rounded-full transition-all duration-300"
            style={{ width: `${progress * 100}%` }}
          />
        </div>
      </div>
    </header>
  );
};
