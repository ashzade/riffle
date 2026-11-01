export interface SmartScrollHookSection {
  title: string;
  rawText: string;
}

export interface SmartScrollFact {
  id: string;
  title: string;
  text: string;
  focusTag?: string;
}

export interface SmartScrollCardMetadata {
  curationType: 'automatic' | 'user_theme';
  slotIndex: number;
  narrativeGroup?: string;
  parentCategory?: string;
}

export interface SmartScrollCard {
  id: string;            // SHA-256 hash of (Wikipedia Page Title + Section Index)
  title: string;         // Clean plain-text article title
  sourceUrl: string;     // URL linking back to the source Wikipedia page
  imageUrl?: string;     // Main preview image URL metadata (if available)
  hookSection: SmartScrollHookSection;
  metadata: SmartScrollCardMetadata;
  facts: SmartScrollFact[]; // Structured fact extractions for horizontal swipe
  leadAttribution?: string;
  focusTag?: string;
  citationsCount?: number;
  globalDailyReaders?: number;
}

export interface CardMetricRecord {
  impressions: number;
  swipes: number;
  createdAt: string; // ISO 8601 string
}

export interface FeedRequest {
  curationType?: 'automatic' | 'user_theme';
  seenIds?: string[];
  limit?: number;
}

export interface FeedResponse {
  cards: SmartScrollCard[];
  stats: {
    totalPoolSize: number;
    trendingCount: number;
    controlCount: number;
    returnedCount: number;
  };
}
