/**
 * EndOfPicksSlide — the strict end-of-picks exhaustion surface (ADR-0013
 * §5.7; story e12s05). It REPLACES the bare LoadingSlide terminal state when
 * the server reports an exhausted ACTIVE topic filter (the `exhaustion` fact),
 * so an exhausted feed never degrades into an empty spinner.
 *
 * Every exit is data-driven — no hardcoded group lists (stop condition):
 *
 *  - "Add a topic" quick-add chips for groups that still have ≥1 serving card
 *    AND that the reader has NOT selected. A group with zero serving cards is
 *    absent from `groupsWithCards` (the server only lists servable groups), and
 *    an already-selected group is filtered out — so a chip is never a dead end.
 *  - "Edit topics" → the full topic editor (the considered broadening path).
 *  - "Show everything" → clears the filter (`groups: []`) + refetches.
 *
 * Gating: App only sets the `exhaustion` fact when FF_TOPIC_ONBOARDING is ON,
 * so with the flag off (or an unfiltered feed) this slide never renders and the
 * feed keeps its existing LoadingSlide terminal state — zero behavior change.
 */

import React, { useEffect } from 'react';
import { Plus } from 'lucide-react';
import { TOPIC_PICKER_SHORT_LABELS } from '../data/curationConfig';
import type { NarrativeGroup } from '../data/curationConfig';
import { telemetryQueue } from '../services/telemetryService';

interface EndOfPicksSlideProps {
  /** Groups with ≥1 serving card right now (the server's exhaustion fact). */
  groupsWithCards: NarrativeGroup[];
  /** The reader's current selection — chips exclude these, so an "add" never
   *  offers a group that is already in the filter. */
  selectedGroups: readonly NarrativeGroup[];
  /** Quick-add: append one group to the filter + refetch. */
  onAddTopic: (group: NarrativeGroup) => void;
  /** Open the full topic editor. */
  onEditTopics: () => void;
  /** Clear the filter (`groups: []`) + refetch the unfiltered feed. */
  onShowEverything: () => void;
}

export const EndOfPicksSlide: React.FC<EndOfPicksSlideProps> = ({
  groupsWithCards,
  selectedGroups,
  onAddTopic,
  onEditTopics,
  onShowEverything,
}) => {
  // Data-driven quick-add chips: serving groups the reader has NOT selected.
  const addableGroups = groupsWithCards.filter(
    (group) => !selectedGroups.includes(group)
  );

  // e12s05: FEED_EXHAUSTED_SHOWN — the exhaustion surface was shown. Fires once
  // per mount (per exhaustion episode): the slide unmounts when the filter is
  // broadened (exhaustion cleared) and remounts on the next exhaustion, so each
  // show counts exactly once without a cross-handler transition ref.
  useEffect(() => {
    telemetryQueue.recordFeedExhaustedShown({
      groupsWithCards: groupsWithCards.length,
    });
    // groupsWithCards is intentionally not a dependency: the count is a property
    // of the episode that started at mount, not a live value to re-report.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    // No page ground of its own: the feed's snap container (FeedContainer) already
    // paints the cream body background. DESIGN.md forbids new surfaces from
    // repainting that contested ground, and the feedAuditGate ratchet fails the
    // build if a new file adopts it — so inherit the container's cream instead.
    <div className="w-full h-full snap-start flex flex-col select-none relative overflow-hidden">
      <div className="flex-1 min-h-0 overflow-y-auto no-scrollbar flex flex-col justify-center px-6 sm:px-8 pt-[max(1.5rem,env(safe-area-inset-top))] pb-[max(1.5rem,env(safe-area-inset-bottom))] max-w-xl mx-auto w-full">
        <div className="w-full text-left">
          <h2 className="text-[27px] sm:text-[31px] font-display font-bold text-[#10231A] leading-[1.14] tracking-tight text-balance">
            That&apos;s the end of your picks.
          </h2>
          <p className="mt-2 text-[14.5px] sm:text-[15px] font-sans font-normal text-[#5B6B61] leading-[1.45]">
            No more cards in your categories.
          </p>

          {addableGroups.length > 0 && (
            <div className="mt-6">
              <p className="text-[13.5px] font-sans font-semibold text-[#47574E] mb-2.5">
                Add a topic
              </p>
              <div className="flex flex-wrap items-center gap-2.5">
                {addableGroups.map((group) => (
                  <button
                    key={group}
                    type="button"
                    onClick={() => onAddTopic(group)}
                    className="inline-flex items-center gap-1.5 min-h-[44px] px-4 py-2 rounded-full bg-[#E6EFE6] hover:bg-[#CFE8D5] text-[#10231A] text-[13px] font-sans font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-[#1F7A4D] focus-visible:outline-offset-2"
                  >
                    <Plus
                      className="w-3.5 h-3.5 shrink-0 text-[#1F7A4D]"
                      aria-hidden="true"
                    />
                    <span>{TOPIC_PICKER_SHORT_LABELS[group]}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="mt-7 flex flex-col gap-2.5">
            <button
              type="button"
              onClick={onEditTopics}
              className="w-full h-[52px] rounded-[14px] bg-[#18623D] hover:bg-[#134C2F] text-white font-sans font-semibold text-[14.5px] sm:text-[15px] inline-flex items-center justify-center gap-2 shadow-sm active:scale-[0.98] transition-all cursor-pointer whitespace-nowrap focus-visible:outline-2 focus-visible:outline-[#1F7A4D] focus-visible:outline-offset-2"
            >
              <span>Edit topics</span>
            </button>
            <button
              type="button"
              onClick={onShowEverything}
              className="w-full h-[52px] rounded-[14px] bg-[#E6EFE6] hover:bg-[#CFE8D5] text-[#10231A] font-sans font-semibold text-[14.5px] sm:text-[15px] inline-flex items-center justify-center gap-2 active:scale-[0.98] transition-all cursor-pointer whitespace-nowrap focus-visible:outline-2 focus-visible:outline-[#1F7A4D] focus-visible:outline-offset-2"
            >
              <span>Show everything</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};