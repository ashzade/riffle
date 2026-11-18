import React, { useEffect } from 'react';
import { ArrowRight, Bookmark, Trash2, X } from 'lucide-react';
import { TopicDirectoryItem } from '../types';

interface SavedTopicsDrawerProps {
  open: boolean;
  savedTopics: TopicDirectoryItem[];
  onClose: () => void;
  onSelectTopic: (topic: TopicDirectoryItem) => void;
  onRemoveTopic: (cardId: string) => void;
}

/**
 * Device-local Saved Topics drawer. Explains clearly that saved items live
 * only on this device without requiring an account.
 */
export const SavedTopicsDrawer: React.FC<SavedTopicsDrawerProps> = ({
  open,
  savedTopics,
  onClose,
  onSelectTopic,
  onRemoveTopic,
}) => {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-[#10231A]/35 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-label="Saved on this device"
      onClick={onClose}
    >
      <aside
        className="w-full max-w-md h-full bg-[#F7F5EE] border-l border-[#10231A]/12 shadow-2xl flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-6 pt-6 pb-4 border-b border-[#10231A]/10 flex items-start justify-between gap-4 shrink-0">
          <div>
            <div className="inline-flex items-center gap-2 text-[11px] font-mono font-medium uppercase tracking-[0.14em] text-[#1F7A4D]">
              <Bookmark className="w-3.5 h-3.5 fill-[#1F7A4D]" />
              <span>Bookmarks</span>
            </div>
            <h2 className="mt-1 font-display font-semibold text-2xl text-[#10231A] leading-tight">
              Saved on this device
            </h2>
            <p className="mt-1 text-xs font-sans text-[#5B6B61] leading-snug">
              Saved on this device only — no account required.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="w-11 h-11 rounded-full border border-[#10231A]/15 hover:border-[#1F7A4D] flex items-center justify-center text-[#10231A] hover:text-[#1F7A4D] transition-colors cursor-pointer shrink-0"
            aria-label="Close saved topics"
            title="Close saved topics"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto px-6 py-4 space-y-3">
          {savedTopics.length === 0 ? (
            <div className="py-16 text-center">
              <Bookmark className="w-8 h-8 text-[#5B6B61]/60 mx-auto mb-3" />
              <p className="font-display font-medium text-lg text-[#10231A]">
                No saved topics yet
              </p>
              <p className="mt-1.5 text-sm font-sans text-[#5B6B61] max-w-xs mx-auto leading-relaxed">
                Tap Save on any card to keep interesting topics handy on this device.
              </p>
            </div>
          ) : (
            savedTopics.map((topic) => {
              const saveId = topic.cardId || topic.id.replace(/^topic_/, '');
              return (
                <div
                  key={topic.id}
                  className="rounded-2xl border border-[#10231A]/12 bg-white/85 hover:border-[#1F7A4D]/45 transition-colors p-4 flex items-center gap-3"
                >
                  <button
                    type="button"
                    onClick={() => {
                      onSelectTopic(topic);
                      onClose();
                    }}
                    className="flex-1 min-w-0 text-left cursor-pointer"
                  >
                    <div className="text-[10px] font-mono font-medium uppercase tracking-[0.14em] text-[#5B6B61] truncate">
                      {topic.category}
                    </div>
                    <div className="mt-0.5 font-display font-semibold text-lg text-[#10231A] leading-snug truncate">
                      {topic.displayName}
                    </div>
                    <div className="mt-1 inline-flex items-center gap-1 text-xs font-mono text-[#1F7A4D]">
                      <span>Open deck</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => onRemoveTopic(saveId)}
                    className="w-11 h-11 rounded-full border border-[#10231A]/12 hover:border-rose-600/40 text-[#5B6B61] hover:text-rose-700 flex items-center justify-center transition-colors cursor-pointer shrink-0"
                    aria-label={`Remove ${topic.displayName} from saved`}
                    title="Remove from saved"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              );
            })
          )}
        </div>
      </aside>
    </div>
  );
};
