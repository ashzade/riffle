/**
 * Content Sourcing pipeline types (docs/content_sourcing_prd.md).
 *
 * A SourcedCandidate is one verbatim passage selected from a free, openly
 * licensed source. The displayed card text is the passage byte-for-byte —
 * the pipeline selects whole paragraphs/fields and never edits them.
 */

export type SourcingSourceName = 'simple-wiki' | 'en-wiki' | 'cleveland';

export const SOURCING_SOURCES: SourcingSourceName[] = ['simple-wiki', 'en-wiki', 'cleveland'];

/** Why a candidate was rejected (logged to logs/sourcing_rejections.jsonl). */
export type SourcingRejectReason =
  | 'empty' // no usable passage in the item
  | 'length' // outside the 40–70 word window (never trimmed to fit)
  | 'blocklist' // teen-safety text blocklist
  | 'boring_opener' // generic encyclopedic filler opener
  | 'disambiguation' // disambiguation page
  | 'narrative' // no narrative cue word (PRD §6 heuristic)
  | 'category' // Wikipedia category blocklist
  | 'eligibility' // Phase 2 hard gate: violence/death or living-person topic
  | 'museum_blocklist' // museum graphic-imagery blocklist
  | 'license' // item license does not permit reuse
  | 'duplicate' // already ingested / rejected / retired
  | 'fetch_error'; // upstream fetch or parse failed

/** Terminal lifecycle state of a source item in the dedupe registry. */
export type SourcedItemStatus = 'pending_review' | 'published' | 'rejected' | 'retired';

/**
 * A verbatim candidate passage, pre-filter. `text` is the complete source
 * paragraph/field exactly as returned by the source API (only whole-
 * paragraph/field selection and entity decoding are applied — no trimming).
 */
export interface SourcedCandidate {
  source: SourcingSourceName;
  /** Source-native stable item id (Wikipedia pageid / CMA artwork id). */
  itemId: string;
  title: string;
  url: string;
  /** The verbatim passage (the card's text). */
  text: string;
  wordCount: number;
  imageUrl?: string;
  imageAttribution?: string;
  /** Wikipedia: page categories — fetched lazily by the expensive filter. */
  categories?: string[];
  license: string;
  licenseUrl: string;
  attribution: string;
  contentNote?: string | null;
}

/** A candidate that passed every filter, ready for review or publication. */
export type SourcedItem = SourcedCandidate;

/** One row of the dedupe registry (data/sourcedItems.json). */
export interface SourcedRegistryEntry {
  source: SourcingSourceName;
  itemId: string;
  title: string;
  status: SourcedItemStatus;
  reason?: SourcingRejectReason | string;
  decidedAt: string; // ISO
  /** Length rejections expire (source text may change); others are permanent. */
  expiresAt?: string; // ISO
  cardId?: string;
}

/** Per-run funnel counters, returned by the pipeline and logged. */
export interface SourcingRunStats {
  source: SourcingSourceName;
  fetched: number;
  duplicates: number;
  rejected: Partial<Record<SourcingRejectReason, number>>;
  accepted: number;
  rounds: number;
}

export interface SourcingRunResult {
  accepted: SourcedItem[];
  stats: SourcingRunStats[];
}
