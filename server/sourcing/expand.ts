/**
 * Verbatim auto-expansion (docs/v2/phase_2 task 3).
 *
 * A single-card verbatim item (one 40–70 word passage) must still launch as a
 * complete 5+ card narrative deck. When a verbatim item is published or
 * approved, we derive its English Wikipedia article and build the full
 * standard card (hook + 5–8 source-ordered fact cards). If the expansion
 * fails (no EN article, too short, gated), the caller falls back to the
 * original verbatim card.
 *
 * The full deck keeps verbatim provenance (sourceOrigin: 'verbatim-expanded',
 * expandedFrom: { source, itemId }) so the item's registry entry, audit trail,
 * and "why you're seeing this" reasoning all trace back to the source.
 */

import { RiffleCard } from '../types.js';
import { NarrativeGroup, fetchWikipediaCard } from '../contentPool.js';
import { inferNarrativeGroup } from './cardBuilder.js';
import { SourcedItem } from './types.js';
import { assessTopicSafety } from '../wikiSafety.js';
import { stripDisambiguator } from '../../src/utils/snippetPipeline.js';

/** DPLA object titles rarely correspond to an English Wikipedia article. */
const EXPANSION_SKIP_SOURCES: ReadonlySet<string> = new Set(['dpla']);

/** Best-effort English Wikipedia title for a sourced item. */
export function deriveExpandTitle(item: SourcedItem): string | null {
  if (EXPANSION_SKIP_SOURCES.has(item.source)) return null;
  const title = stripDisambiguator((item.title || '').trim());
  if (!title || title.length < 3) return null;
  return title;
}

/**
 * Builds the full 5+ card deck for a verbatim item, or null when the item
 * cannot be expanded (hard safety gate, missing article, too few facts).
 *
 * This performs network fetches (Wikipedia + media); callers should
 * `await` it with a timeout budget and fall back to the verbatim card.
 */
export async function expandVerbatimItem(item: SourcedItem): Promise<RiffleCard | null> {
  const title = deriveExpandTitle(item);
  if (!title) return null;

  // Hard safety gate on the verbatim passage itself — an ineligible topic
  // must never publish, expanded or not. V1 gap F-03: this path used to call
  // the gate with NO categories, so the living-person rule never fired; it
  // now hydrates complete categories + the `Category:Living people` membership
  // probe + Wikidata vitality, and fails closed on an unverifiable biography.
  const eligibility = await assessTopicSafety({ title, text: item.text }, { strict: true });
  if (!eligibility.ok) {
    console.log(`[Expand] Refusing \"${title}\": ${eligibility.reasons.join(', ')}`);
    return null;
  }

  const group: NarrativeGroup =
    (inferNarrativeGroup(item) as NarrativeGroup) || 'historical_mystery';

  try {
    const card = await fetchWikipediaCard(title, group, `expanded:${item.source}`);
    if (!card || card.facts.length < 5) return null;

    // Preserve verbatim provenance + contentNote on the expanded deck.
    const contentNote = card.contentNote ?? card.metadata?.contentNote ?? eligibility.contentNote ?? item.contentNote ?? undefined;
    card.contentNote = contentNote;
    card.metadata = {
      ...card.metadata,
      sourceOrigin: 'verbatim-expanded',
      sourceName: item.source,
      expandedFrom: { source: item.source, itemId: item.itemId },
      ...(contentNote ? { contentNote } : {}),
    };
    return card;
  } catch (err) {
    console.warn(`[Expand] Failed for \"${title}\":`, (err as Error)?.message || err);
    return null;
  }
}
