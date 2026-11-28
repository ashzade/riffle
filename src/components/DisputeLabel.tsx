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
const BASE = 'font-mono font-medium uppercase text-[11px] text-[#8A6420] tracking-[0.14em] leading-none';

const VARIANTS = {
  pill: `shrink-0 rounded-full border border-[#8A6420]/35 px-2 py-[3px] ${BASE}`,
  bare: 'whitespace-nowrap shrink-0 text-right ' + BASE,
} as const;

export type DisputeLabelVariant = keyof typeof VARIANTS;

export const DisputeLabel: React.FC<{ label: string; variant?: DisputeLabelVariant }> = ({
  label,
  variant = 'pill',
}) => <span className={VARIANTS[variant]}>{label}</span>;
