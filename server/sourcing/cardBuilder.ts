/**
 * Builds a RiffleCard from an accepted SourcedItem (PRD §3.2).
 *
 * The card's `hookSection.rawText` is the verbatim source passage — the
 * entire selected paragraph/field, byte-for-byte. The card carries:
 *  - zero facts (it is a single-slide verbatim card)
 *  - `metadata.sourceOrigin: 'verbatim'` so the feed engine, pool cleanup,
 *    and client all special-case it (no fact gating, no text re-processing)
 *  - license + attribution for the passage (and image, when present)
 *  - a stable id derived from source + item id (dedupe is exact)
 */

import crypto from 'crypto';
import { RiffleCard } from '../types.js';
import { CURRENT_QUALITY_VERSION } from '../../src/utils/snippetPipeline.js';
import { estimateReadSeconds } from '../chronology.js';
import { classifyUnsafeMedia } from '../mediaScoring.js';
import { SourcedItem, SourcingSourceName } from './types.js';

export function sourceCardId(item: SourcedItem): string {
  return crypto.createHash('sha256').update(`${item.source}:${item.itemId}`).digest('hex');
}

const SOURCE_LABELS: Record<SourcingSourceName, string> = {
  'simple-wiki': 'Wiki',
  'en-wiki': 'Wiki',
  cleveland: 'CMA',
};

/**
 * Coarse topic grouping for the narrativeGroup metadata field. Reuses the
 * four existing groups; a keyword sniff over title+text is sufficient here
 * because verbatim cards are single-slide and the group only drives
 * diversity ranking, not content.
 */
export function inferNarrativeGroup(item: SourcedItem): string {
  const t = `${item.title} ${item.text}`.toLowerCase();
  if (/(mystery|lost|disappear|unsolved|ancient|histor|war|battle|expedition|voyage|empire|kingdom|ruin|archaeolog)/.test(t)) {
    return 'HISTORICAL_MYSTERY';
  }
  if (/(science|discover|phenomenon|star|planet|animal|plant|fossil|evolution|volcano|ocean|ice|climate|physics|chemistry)/.test(t)) {
    return 'SCIENTIFIC_PHENOMENON';
  }
  if (/(invention|machine|engine|device|tool|computer|telegraph|telephone|radio|engineer)/.test(t)) {
    return 'SCIENTIFIC_PHENOMENON';
  }
  return 'CULTURAL_LORE';
}

export function buildSourcedCard(item: SourcedItem): RiffleCard {
  const now = new Date().toISOString();
  const id = sourceCardId(item);
  const sensitiveSubject = Boolean(item.contentNote);
  const safeImageUrl =
    item.imageUrl &&
    !classifyUnsafeMedia({
      url: item.imageUrl,
      description: item.imageAttribution,
      topicTitle: item.title,
      sensitiveSubject,
    })
      ? item.imageUrl
      : undefined;
  const hasImage = Boolean(safeImageUrl);

  return {
    id,
    title: item.title,
    sourceUrl: item.url,
    // The verbatim passage. Never sanitized, trimmed, or re-chunked — the
    // client renders it as-is (PRD §3.2).
    hookSection: { title: item.title, rawText: item.text },
    facts: [],
    mediaType: hasImage ? 'image' : 'text_dominant',
    mediaTier: hasImage ? 4 : undefined,
    mediaSource: hasImage ? item.imageAttribution : undefined,
    imageUrl: safeImageUrl,
    contentNote: item.contentNote ?? undefined,
    metadata: {
      curationType: 'automatic',
      slotIndex: 0,
      narrativeGroup: inferNarrativeGroup(item),
      parentCategory: SOURCE_LABELS[item.source],
      sourceOrigin: 'verbatim',
      sourceName: item.source,
      contentNote: item.contentNote ?? undefined,
    },
    license: item.license,
    licenseUrl: item.licenseUrl,
    leadAttribution: item.attribution,
    focusTag: SOURCE_LABELS[item.source],
    takeaways: [],
    estimatedReadSeconds: estimateReadSeconds(item.text, []),
    declaredCardCount: 1,
    wordCount: item.wordCount,
    sourcedAt: now,
    addedAt: now,
    qualityVersion: CURRENT_QUALITY_VERSION,
  };
}
