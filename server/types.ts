export interface RiffleHookSection {
  title: string;
  rawText: string;
}

export interface RiffleFact {
  id: string;
  title: string;
  text: string;
  focusTag?: string;
  score?: number;
  labelSource?: 'llm' | 'section' | 'content' | 'default';
  // Chronology engine (docs/riffle-v2.md §1.1): narrative arc stage
  arcStage?: ArcStage;
  // Per-fact mixed media (docs/mixed-media.md §3.1): each fact carries its own
  // distinct archival image/video so fact cards are never text-only by default.
  mediaUrl?: string;
  mediaType?: RiffleMediaType;
  mediaTier?: RiffleMediaTier;
  mediaSource?: string;
  videoUrl?: string;
  videoThumbnailUrl?: string;
  youtubeVideoId?: string;
  aspectRatio?: string;
  mediaAttribution?: string;
  mediaCaption?: string;
}

export type FeedPoolType =
  | 'anchor'
  | 'new_arrivals'
  | 'skipped'
  | 'wildcard'
  | 'matched'
  | 'probation';

export interface RiffleCardMetadata {
  curationType: 'automatic' | 'user_theme';
  slotIndex: number;
  narrativeGroup?: string;
  parentCategory?: string;
  // Pre-narrated source provenance (docs/pre-narrated-sources-plan.md §1):
  // lets the dead-media re-resolution pass re-fetch from the originating
  // source instead of burning the YouTube/Smithsonian cascade.
  sourceOrigin?: 'pre_narrated';
  sourceName?: 'apod' | 'dpla' | 'wiki-dyk';
  // Ranking transparency (docs/riffle-improvements.md §2): the blended
  // rank score and the honest selection reason, surfaced for the "why you're
  // seeing this" UI (item 1) and audit.
  rankScore?: number;
  feedReason?: string | null;
  feedPool?: FeedPoolType;
  isResurfaced?: boolean;
}

export type RiffleMediaType = 'video' | 'image' | 'text_dominant';
export type RiffleMediaTier = 1 | 2 | 3 | 4;
export type ArcStage = 'background' | 'event' | 'outcome';

export interface RiffleCard {
  id: string;            // SHA-256 hash of (Wikipedia Page Title + Section Index)
  title: string;         // Clean plain-text article title
  sourceUrl: string;     // URL linking back to the source Wikipedia page
  imageUrl?: string;     // Main preview image URL metadata (if available)
  mediaType: RiffleMediaType; // 'video' | 'image' | 'text_dominant'
  mediaTier?: RiffleMediaTier; // Tier 1: Wikimedia, Tier 2: NASA, Tier 3: YouTube CC, Tier 4: Image
  mediaSource?: string;  // e.g. 'Wikimedia Commons', 'NASA Image & Video Library', 'YouTube (Creative Commons)'
  videoUrl?: string;     // Direct .mp4 or .webm stream URL for native inline loop (Tiers 1 & 2)
  videoThumbnailUrl?: string; // Poster / preview frame
  youtubeVideoId?: string; // Creative Commons YouTube fallback video ID (Tier 3)
  aspectRatio?: string;  // e.g. '16/9', '16/10'
  hookSection: RiffleHookSection;
  metadata: RiffleCardMetadata;
  facts: RiffleFact[]; // Structured fact extractions for horizontal swipe
  // Engagement loops (docs/riffle-v2.md §2.1): end-of-deck summary card
  takeaways?: string[]; // 3 extracted key takeaways (deterministic, no LLM)
  estimatedReadSeconds?: number;
  // Standardized topic structure (docs/riffle-improvements.md §3):
  // declared total slides (hook + facts + takeaways), computed from the actual
  // fact list at harvest so the declared total always matches the real deck.
  declaredCardCount?: number;
  // Related-topics graph (docs/riffle-improvements.md §3): titles of
  // related Wikipedia pages for Up Next / Go Deeper recommendations.
  relatedTopics?: string[];
  leadAttribution?: string;
  focusTag?: string;
  citationsCount?: number;
  globalDailyReaders?: number;
  addedAt?: string;
  qualityVersion?: number;
  topicQualityScore?: number;
}

export type DislikeReason = 'not_for_me' | 'low_quality';

export interface DownvoteVoteRecord {
  votedAt: number; // epoch ms
  fitFactor: number;
  reason?: DislikeReason;
}

// Global per-card engagement counters. Every quality-signal input
// (docs/riffle-improvements.md §2) is tracked so the quality score can
// be computed from real, auditable counts rather than a single swipe ratio.
export interface CardMetricRecord {
  impressions: number;
  swipes: number;
  completions: number; // topic_complete
  goDeeper: number; // go_deeper_open
  saves: number; // topic_save
  shares: number; // share
  positiveFeedback: number; // more_like_this
  negativeFeedback: number; // less_like_this
  // Distinct devices that have seen the card, and those that returned (>=2
  // visits) — the inputs for the return-visit rate.
  visitors: number;
  returnVisitors: number;
  createdAt: string; // ISO 8601 string
  // Per-voter weighted downvote map (capped at 1 active downvote per deviceId).
  downvotes?: Record<string, DownvoteVoteRecord>;
  // Tracks whether this card has ever had dampener < 1 so recovery rate can be measured.
  everDampened?: boolean;
}

// Per-device signal record: this user's own engagement with one card. The
// source of truth for personalization and for anti-gaming dedupe/rate-limits.
export interface UserSignalRecord {
  visits: number;
  completions: number;
  goDeeper: number;
  saves: number;
  shares: number;
  positiveFeedback: number;
  negativeFeedback: number;
  lastVisitAt: number; // epoch ms
  // Anti-gaming: per-day counters + the day they were last reset (YYYY-MM-DD).
  dayKey: string;
  dayCompletions: number;
  dayGoDeeper: number;
  daySaves: number;
  dayShares: number;
  dayFeedback: number;
  dayImpressions: number;
  daySwipes: number;
  // Anti-gaming: per-event-type last timestamp for window dedupe, so a user
  // can perform distinct actions (go-deeper then save) close together, but
  // cannot spam the *same* action (e.g. double-tap save) to inflate a card.
  lastOneShot: Record<string, number>;
  // Active explicit vote direction for accurate switching / clearing.
  lastFeedbackVote?: 'up' | 'down' | null;
}

export interface DownvoteHistoryEntry {
  cardId: string;
  category: string;
  tags: string[];
  votedAt: number;
}

export interface SessionDampenEntry {
  cardId: string;
  tags: string[];
  remainingSlots: number;
  createdAt: number;
}

// One row of the ranking audit trail: why a card was placed where it was.
export interface FeedDecisionRecord {
  deviceId: string;
  cardId: string;
  title: string;
  slotIndex: number;
  globalQuality: number;
  personalRelevance: number;
  finalScore: number;
  reason: string | null;
  coldStart: boolean;
  wildcard?: boolean;
  pool?: FeedPoolType;
  isResurfaced?: boolean;
  // Shadow mode comparison fields (Section 4 & 6): logged next to active scores
  shadowGlobalQuality?: number;
  shadowFinalScore?: number;
  shadowDampener?: number;
  relativeDislike?: number;
  createdAt: string; // ISO 8601
}

// Quality-score weights. Deliberate actions (go-deeper, saves, explicit
// feedback) are weighted above passive ones; dwell time is deliberately
// excluded (weight 0) so the feed never optimizes for compulsion — honoring
// the "guilt-free" promise. All values are configurable (see qualityScore.ts).
export interface QualityWeights {
  completion: number;
  goDeeper: number;
  saves: number;
  shares: number;
  positiveFeedback: number;
  negativeFeedback: number; // negative = penalty
  returnVisit: number;
  dwell: number;
}

export interface FeedRequest {
  curationType?: 'automatic' | 'user_theme';
  seenIds?: string[];
  seenTitles?: string[];
  skippedIds?: string[];
  skippedTitles?: string[];
  lastVisitAt?: number;
  batchSeed?: string | number;
  limit?: number;
  // Device identity for personalization (docs/riffle-improvements.md §2).
  // Optional: when absent, the feed falls back to the global quality prior.
  deviceId?: string;
}

export interface FeedResponse {
  cards: RiffleCard[];
  stats: {
    totalPoolSize: number;
    trendingCount: number;
    controlCount: number;
    wildcardCount?: number;
    newArrivalsCount?: number;
    skippedResurfacedCount?: number;
    probationCount?: number;
    returnedCount: number;
  };
}
