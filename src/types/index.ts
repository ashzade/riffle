export type CardType = 'narrative' | 'statement' | 'highlight' | 'media_spotlight' | 'rabbit_hole';

export interface RabbitHoleTarget {
  slug: string;
  displayName: string;
  previewExtract: string;
  category: string;
  cardCount?: number;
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
  mediaAttribution?: string;
  leadAttribution?: string;
  mediaCaption?: string;
  sourceUrl: string;
  rabbitHoleTarget?: RabbitHoleTarget;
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

export interface TopicDirectoryItem {
  id: string;
  slug: string;
  displayName: string;
  category: string;
  searchQueries: string[];
  articleWordCount: number;
  internalLinksDegree: number;
  isBiography: boolean;
  rollingAttentionVelocity: number;
  featuredQuote: string;
  leadImage: string;
  leadAttribution: string;
  videoUrl?: string;
  mediaType?: 'video' | 'image' | 'text_dominant';
  youtubeVideoId?: string;
  wikipediaSlug: string;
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
