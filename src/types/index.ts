export type CardType = 'narrative' | 'statement' | 'summary';

export type ArcStage = 'background' | 'event' | 'outcome';

export interface TopicChapter {
  sectionIndex: number;
  sectionTitle: string;
  passages: string[];
  mediaUrl?: string;
  mediaType?: 'video' | 'image' | 'text_dominant';
  mediaAttribution?: string;
}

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
  sectionTitle?: string;
  chapterIndex?: number;
  isChapterCard?: boolean;
  extractText: string;
  boldEmphasisPhrase?: string;
  mediaUrl?: string;
  mediaType?: 'video' | 'image' | 'text_dominant';
  mediaTier?: 1 | 2 | 3 | 4;
  mediaSource?: string;
  videoUrl?: string;
  videoThumbnailUrl?: string;
  youtubeVideoId?: string;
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
  citationsCount: number;
  historicalRevisions: number;
  globalDailyReaders: number;
  wikipediaClicks: number;
  citationClicks: number;
  dwellTimeSeconds: number;
  attentionVelocity: number;
  articleWordCount: number;
  internalLinksDegree: number;
}

export type FeedPoolType =
  | 'today_feature'
  | 'anchor'
  | 'new_arrivals'
  | 'skipped'
  | 'wildcard'
  | 'matched'
  | 'probation';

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
  // Ranking transparency (docs/riffle-improvements.md §2): the honest
  // reason this topic was selected and its blended rank score.
  feedReason?: string | null;
  rankScore?: number;
  feedPool?: FeedPoolType;
  isResurfaced?: boolean;
  isTodayFeature?: boolean;
  isTodaysTopic?: boolean;
  isNewSinceLastVisit?: boolean;
  disputeLabel?: 'Legend' | 'Disputed' | 'Myth' | null;
  hasMoreChapters?: boolean;
  lastLoadedSectionIndex?: number;
  loadedExtraChapters?: number;
  leadImage: string;
  leadAttribution: string;
  videoUrl?: string;
  mediaType?: 'video' | 'image' | 'text_dominant';
  youtubeVideoId?: string;
  wikipediaSlug: string;
  /** Display label for the header source link (e.g. 'NASA', 'CMA', 'Wiki') */
  sourceLabel?: string;
  qualityVersion?: number;
  sourceOrigin?: 'pre_narrated' | 'verbatim';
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
