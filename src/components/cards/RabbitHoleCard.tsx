import React from 'react';
import { ArrowDown, GitBranch } from 'lucide-react';
import { FeedCard } from '../../types';

interface RabbitHoleCardProps {
  card: FeedCard;
  onBranchOff: (targetSlug: string) => void;
  onScrollNext: () => void;
  onOpenMenu: () => void;
}

export const RabbitHoleCard: React.FC<RabbitHoleCardProps> = ({
  card,
  onBranchOff,
  onScrollNext,
  onOpenMenu,
}) => {
  const target = card.rabbitHoleTarget || {
    slug: 'hellenistic-astronomy',
    displayName: 'Hellenistic Planetary Epicycles',
    category: 'Archaeology & Antiquity',
    previewExtract: 'Ancient Greek geometric models calculating lunar and planetary distance with startling precision.',
  };

  return (
    <article className="relative w-full h-[100dvh] max-h-[100dvh] bg-[#F7F7F7] flex flex-col justify-between p-6 md:p-12 select-none overflow-hidden border-b border-neutral-200">
      {/* Top Bar (Clean minimal header) */}
      <header className="flex items-center justify-between z-20 shrink-0">
        <button
          onClick={onOpenMenu}
          className="w-10 h-10 flex items-center justify-center rounded-full hover:bg-neutral-200 transition-colors text-neutral-900 cursor-pointer"
          aria-label="Open Directory & Topics"
        >
          <div className="w-5 flex flex-col gap-1.5">
            <span className="block h-[1.5px] w-full bg-neutral-900 rounded-full"></span>
            <span className="block h-[1.5px] w-3/4 bg-neutral-900 rounded-full"></span>
          </div>
        </button>
      </header>

      {/* Main Gateway Card */}
      <div className="relative max-w-xl mx-auto w-full my-auto z-10 py-4">
        <h2 className="text-3xl md:text-5xl font-medium tracking-tight text-neutral-950 font-display leading-[1.08] mb-6">
          Ready to dive down the rabbit hole?
        </h2>

        {/* Pathway Visualizer */}
        <div className="bg-white rounded-3xl p-6 md:p-8 border border-neutral-200/90 shadow-sm mb-6">
          <div className="flex items-center gap-3 text-xs font-mono text-neutral-400 mb-4">
            <span className="text-neutral-900 font-semibold">{card.topicDisplayName}</span>
            <span>→</span>
            <span className="text-emerald-700 font-semibold">{target.displayName}</span>
          </div>

          <p className="text-sm md:text-base text-neutral-700 leading-relaxed mb-6">
            {target.previewExtract || card.extractText}
          </p>

          <button
            onClick={() => onBranchOff(target.slug)}
            className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-6 py-3 rounded-full bg-neutral-950 text-white text-xs font-semibold uppercase tracking-wider hover:bg-neutral-800 transition-all cursor-pointer shadow-md active:scale-[0.98]"
          >
            <GitBranch className="w-4 h-4" />
            <span>Branch Stream Down This Topic ▷</span>
          </button>
        </div>

        <div className="text-xs text-neutral-400 font-mono text-center">
          Or continue scrolling to remain on the general global feed
        </div>
      </div>

      {/* Bottom Bar */}
      <footer className="flex items-center justify-between shrink-0 pt-4 border-t border-neutral-200 z-20">
        <button
          onClick={onScrollNext}
          className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-full border border-neutral-300 text-neutral-700 text-[11px] font-mono uppercase tracking-wider hover:border-neutral-900 transition-colors cursor-pointer"
        >
          <span>Skip & Scroll</span>
          <ArrowDown className="w-3 h-3 animate-soft-bounce" />
        </button>
      </footer>
    </article>
  );
};
