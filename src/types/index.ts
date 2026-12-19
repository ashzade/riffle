export type CardType = 'narrative' | 'statement' | 'summary';

export type ArcStage = 'background' | 'event' | 'outcome';

export interface FeedCard {
  id: string;
  topicId: string;
  topicSlug: string;
  topicDisplayName: string;
  cardType: CardType;
  title: string;
  headlineHook?: string;
  focusTag: string;
  score?: number;
  labelSource?: 'llm' | 'section' | 'content' | 'default';
  arcStage?: ArcStage;
  /** Cleaned section/chapter heading for this card's sub-story (when available). */
  chapterTitle?: string;
  /** Zero-based chapter sequence index for detecting topic jumps deterministically. */
  chapterIndex?: number;
  /** True on the first card of a new chapter/section within a deck. */
  isChapterStart?: boolean;
  /** Narrative beat role assigned by the Python deck planner (v2 single pipeline). */
  role?: 'setup' | 'turn' | 'payoff';
  /** Verbatim source sentence IDs (e.g. ["s3", "s4", "s5"]). */
  sentenceIds?: string[];
  /** Source paragraph ID within the Wikipedia article. */
  paragraphId?: number;
  /** Raw/cleaned Wikipedia section title for this card. */
  sectionTitle?: string;
  extractText: string;
  boldEmphasisPhrase?: string;
  mediaUrl?: string;
  mediaType?: 'video' | 'image' | 'text_dominant';
  mediaTier?: 1 | 2 | 3 | 4;
  mediaSource?: string;
  videoUrl?: string;
  videoThumbnailUrl?: string;
  youtubeVideoId?: string;
  /** Embed start window (seconds) so long videos play an interesting slice (R2). */
  youtubeStart?: number;
  aspectRatio?: string;
  videoTranscodes?: Array<{ url: string; width?: number; height?: number; mime?: string; label?: string }>;
  clipStartSec?: number;
  clipEndSec?: number;
  mediaWidth?: number;
  mediaHeight?: number;
  ambientVideoUrl?: string;
  ambientVideoPoster?: string;
  pacingReason?: 'cadence' | 'no_media';
  mediaAttribution?: string;
  leadAttribution?: string;
  mediaCaption?: string;
  sourceUrl: string;
  /** ADR-0005: the exact source-article revision this card's deck was cut from
   * (pipeline-sourced cards only). Renders the reader's oldid permalink; never feeds
   * a ranking signal (phase-0 guardrail #1, ADR-0003). */
  sourceRevisionId?: string;
  citationsCount: number;
  historicalRevisions: number;
  globalDailyReaders: number;
  wikipediaClicks: number;
  citationClicks: number;
  dwellTimeSeconds: number;
  attentionVelocity: number;
  articleWordCount: number;
  internalLinksDegree: number;
  /** Dispute kicker (V1, docs/v2/phase_4 task 3): Legend / Disputed / Myth. */
  disputeLabel?: 'Legend' | 'Disputed' | 'Myth';
}

export type FeedPoolType =
  | 'anchor'
  | 'new_arrivals'
  | 'skipped'
  | 'wildcard'
  | 'matched'
  | 'probation';

/** V1 Related Topics rabbit hole (docs/v2/phase_5 task 1): a resolved related topic. */
export interface RelatedTopicRef {
  id: string;
  title: string;
  category: string | null;
  /** Estimated read time for the related story, when known. */
  readSeconds?: number;
}

export interface TopicDirectoryItem {
  id: string;
  // Canonical content-pool card id (the deck's hook card). This is the stable
  // identifier used in share URLs (`/?t=<cardId>`) and for deep-linking —
  // distinct from `id`, which is the derived `topic_<cardId>`.
  cardId?: string;
  slug: string;
  displayName: string;
  category: string;
  searchQueries: string[];
  articleWordCount: number;
  internalLinksDegree: number;
  isBiography: boolean;
  rollingAttentionVelocity: number;
  featuredQuote: string;
  // Engagement loops (docs/riffle-v2.md §2.1): end-of-deck summary card
  takeaways?: string[];
  estimatedReadSeconds?: number;
  // Standardized topic structure (docs/riffle-improvements.md §3):
  // declared total slides (hook + facts + takeaways) from the harvest — the
  // displayed deck total must always match it.
  declaredCardCount?: number;
  // Related-topics graph (docs/riffle-improvements.md §3)
  relatedTopics?: string[];
  // V1 Related Topics rabbit hole (docs/v2/phase_5 task 1): 3–5 resolved,
  // valid, non-retired related topics stamped server-side at delivery.
  relatedResolved?: RelatedTopicRef[];
  // Ranking transparency (docs/riffle-improvements.md §2): the honest
  // reason this topic was selected and its blended rank score. Rendered by the
  // "why you're seeing this" UI (item 1); null = no honest reason, show nothing.
  feedReason?: string | null;
  rankScore?: number;
  feedPool?: FeedPoolType;
  isResurfaced?: boolean;
  // V1 feed ordering flags (docs/v2/phase_3 task 2): the pinned daily
  // "Today's Topic" and topics published since this visitor's last visit.
  isTodaysTopic?: boolean;
  isNewSinceLastVisit?: boolean;
  // V1 (docs/v2/phase_4): dispute kicker (Legend / Disputed / Myth) and the
  // number of chapters remaining past the initial deck ("Dive deeper").
  disputeLabel?: 'Legend' | 'Disputed' | 'Myth';
  contentNote?: string | null;
  chaptersRemaining?: number;
  leadImage: string;
  leadAttribution: string;
  videoUrl?: string;
  mediaType?: 'video' | 'image' | 'text_dominant';
  youtubeVideoId?: string;
  /** Embed start window (seconds) — the card-friendly slice R2 requires. */
  youtubeStart?: number;
  wikipediaSlug: string;
  /** Display label for the header source link (e.g. 'NASA', 'DPLA', 'Wiki') */
  sourceLabel?: string;
  qualityVersion?: number;
  // Content Sourcing provenance (docs/content_sourcing_prd.md §3.2):
  // 'verbatim' topics are single-slide and bypass the 5-fact floor,
  // modularization, and summary card.
  sourceOrigin?: 'pre_narrated' | 'verbatim' | 'verbatim-expanded';
  cards: FeedCard[];
}

export interface UserSession {
  pseudonym: string;
  savedCards: string[];
  branchedTopics: string[];
  cardsViewed: number;
  totalDwellSeconds: number;
  citationClicks: number;
  wikiClicks: number;
}
