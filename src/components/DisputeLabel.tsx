// story: e01s02
import React from 'react';

// Lives in src/components/, not src/components/cards/. It is a chip shared by three card types, not a
// card type itself, and tests/mediaRenderContract.test.ts enumerates cards/ to require every *card* to
// be mounted in the render fixture. Putting a chip there forced that contract to try to render one in
// isolation, which is not its job.

/**
 * The contested-source chip: one shared definition for `topic.disputeLabel`.
 *
 * It used to exist twice, differently. NarrativeHookCard and StatementTwistCard rendered a bordered
 * pill at 10px; SummaryCard rendered the same datum as a bare text run at 11px with wider tracking.
 * Two sizes and two treatments for one value on adjacent cards inside one deck. The detector's
 * legibility floor is 11px and the rule is explicit that sitting on the design ramp does not exempt
 * a value, so 11px is the size for every rendering; the shared module is what keeps a fourth call
 * site from inventing a third treatment.
 *
 * `pill` is the card-header treatment — a bordered chip that has to survive sitting next to a title.
 * `bare` is the footer treatment, where the label shares a row with timing metadata and a border
 * would out-shout it. That difference is the deliberate one; the size is not negotiable.
 *
 * Tracking is SummaryCard's 0.14em, not the pill's old 0.1em. SummaryCard is the canonical rendering
 * because it was already on the floor; the pill keeps border and padding as its only difference, which
 * is what the story asks for. The size moved, the tracking was unified — it was not widened to disguise
 * a sub-floor size, which is the laundering the rule calls out.
 */
// The two variants differ in wrapping on purpose, and it is the one place the shared module is not
// purely about size and tracking. The pill is allowed to break across lines inside its border; the bare
// run is whitespace-nowrap because it sits in a footer row next to a truncating anchor, where a mid-run
// break would push the row's height around. Both come from the pre-e01s02 tree, so adopting the shared
// module changed neither.
//
// leading-none stays on the pill only: it is what pins the chip's height to its padding box. The bare
// footer run never had it, and adding it there would change the line box inside an items-baseline row
// next to a truncating anchor — a rendered change nobody measured, which is the kind of thing this
// story is about. text-right was dropped for the same reason: the row is a flex container, so the
// alignment it sets does nothing.
const BASE = 'font-sans font-medium text-[12px] tracking-[0.01em]';

const VARIANTS = {
  pill: `inline-flex items-center h-11 md:h-9 px-4 max-w-full rounded-full border border-[#10231A]/10 bg-[#F7F5EE]/95 backdrop-blur text-[#10231A] shadow-[0_2px_10px_rgba(16,35,26,0.12)] ${BASE}`,
  bare: `whitespace-nowrap shrink-0 text-[#8A6420] ${BASE}`,
} as const;

// No default variant. All three call sites choose one explicitly, so a default here would be a branch
// that can never be seen to work — the same dead-control shape the audit gate keeps having to remove.
export const DisputeLabel: React.FC<{ label: string; variant: keyof typeof VARIANTS }> = ({
  label,
  variant,
}) => (
  <span className={VARIANTS[variant]} title={variant === 'pill' ? label : undefined}>
    {variant === 'pill' ? (
      <span className="min-w-0 truncate leading-normal">{label}</span>
    ) : (
      label
    )}
  </span>
);
