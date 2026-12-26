import type { DeckCard } from '../src/utils/cardFlow.js';
import type { NarrativeGroup } from '../src/data/curationConfig.js';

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
  /** Embed start window (seconds) so long videos play an interesting slice (R2). */
  youtubeStart?: number;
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
  /** Whether LLM curation produced the deck facts and which provider ran. */
  curationProvider?: 'local' | 'gemini' | 'deterministic';
  usedLlm?: boolean;
  /** Exact reason LLM curation did not produce the deck (queryable in Postgres). */
  curationFallbackReason?: string;
  // Pre-narrated source provenance (docs/pre-narrated-sources-plan.md §1):
  // lets the dead-media re-resolution pass re-fetch from the originating
  // source instead of burning the YouTube/Smithsonian cascade.
  // 'verbatim' (docs/content_sourcing_prd.md §3.2): the card text is the
  // source passage byte-for-byte — the feed engine, pool cleanup, and client
  // all special-case it (no fact gating, no text re-processing).
  sourceOrigin?: 'pre_narrated' | 'verbatim' | 'verbatim-expanded';
  sourceName?: 'apod' | 'dpla' | 'wiki-dyk' | 'simple-wiki' | 'en-wiki' | 'cleveland';
  /**
   * The deck on this card was published by another system and must be rendered as
   * published (docs/v2/riffle-deck-pipeline.md §8). `riffle-pipeline` plans, validates,
   * judges and repairs a deck into a document; re-chunking or §C-filtering its cards on the
   * way to the reader would silently drop content upstream approved (measured: 15 of a real
   * 28-card deck's cards). Only this marker opts a card out of that filtering.
   */
  deckProvenance?: 'riffle-pipeline';
  /**
   * `deckContentHash()` of the document this card was built from. The card id is keyed to the
   * source *revision*, which is what serving should look at; this is what an automated import
   * looks at to decide it has nothing to do, so a steady-state pass costs a directory read and
   * no network.
   */
  deckContentHash?: string;
  /**
   * ADR-0005: the exact source-article revision this card's deck was cut from (the deck
   * document's `revision_id`). Lets the app answer "which version of the article?" without
   * re-deriving it from prose. Recorded on the pipeline path only; mechanical sourcing sets none.
   */
  sourceRevisionId?: string;
  // Dispute / myth labeling (docs/v2/phase_2 task 5).
  disputeLabel?: 'Legend' | 'Disputed' | 'Myth';
  /**
   * The COMPLETE article category set the safety gate ran with, lowercased
   * (V1 gap F-03). Persisted on the archive row so serving-time re-checks need
   * no network round trip.
   */
  categories?: string[];
  /** Wikidata vitality the F-03 gate ran with (person topics only). */
  birthYear?: number | null;
  deathYear?: number | null;
  /** Wikidata entity is a human (P31 → Q5 & friends). */
  personEntity?: boolean;
  /** Vitality came from a resolved Wikidata entity (F-03). */
  vitalityVerified?: boolean;
  /**
   * Which gate produced the safety signals above (V1 gap F-03). Rows written
   * before the gate was hardened carry a truncated category list and a
   * `safetyVerified: true` that no longer means anything; the serving gate only
   * trusts signals stamped with the current SAFETY_SIGNALS_VERSION.
   */
  safetySignalsVersion?: number;
  /**
   * True when the living-person gate ran against verified signals — complete
   * categories and/or a resolved Wikidata vitality (V1 gap F-03). Archive-only
   * topics without this flag are not served until the safety sweep verifies
   * them (fail closed).
   */
  safetyVerified?: boolean;
  // Sensitive-subject advisory (V1 §6.3).
  contentNote?: string | null;
  // Auto-expansion provenance (docs/v2/phase_2 task 3): single-card verbatim
  // items expanded into a full 5+ card deck from the English Wikipedia article.
  expandedFrom?: { source: string; itemId: string };
  // Ranking transparency (docs/riffle-improvements.md §2): the blended
  // rank score and the honest selection reason, surfaced for the "why you're
  // seeing this" UI (item 1) and audit.
  rankScore?: number;
  feedReason?: string | null;
  feedPool?: FeedPoolType;
  isResurfaced?: boolean;
  // V1 feed ordering (docs/v2/phase_3 task 2): the pinned daily featured topic
  // and topics published since this visitor's last visit.
  isTodaysTopic?: boolean;
  isNewSinceLastVisit?: boolean;
  // V1 "Dive deeper" (docs/v2/phase_4 task 4): how many chapters of the
  // source article remain past the initial deck (absent = fully covered).
  chaptersRemaining?: number;
  // V1 Related Topics rabbit hole (docs/v2/phase_5 task 1): 3–5 resolved,
  // valid, non-retired related topics stamped server-side at delivery.
  relatedResolved?: RelatedTopicRef[];
  /**
   * Archive serving marker (V1 gap F-01): the card is a compact, rankable
   * stub of a permanent-archive topic and its deck is loaded lazily by
   * `hydrateServingCards()` before the batch is returned. `archiveFactCount`
   * is the STORED fact-slide count that qualified it for serving.
   */
  deckServing?: 'pool' | 'archive';
  archiveFactCount?: number;
}

/** V1 Related Topics rabbit hole (docs/v2/phase_5 task 1). */
export interface RelatedTopicRef {
  id: string;
  title: string;
  category: string | null;
  /** Estimated read time for the related story, when known. */
  readSeconds?: number;
}

export type RiffleMediaType = 'video' | 'image' | 'text_dominant';
export type RiffleMediaTier = 1 | 2 | 3 | 4;

/** A downloadable rendition of a source video (Phase 6 media shims, docs/v2/phase_7). */
export interface VideoTranscodeOption {
  url: string;
  height?: number;
  width?: number;
  fps?: number;
  sizeBytes?: number;
  mime?: string;
  label?: string;
  qualityLabel?: string;
}

/** Outcome of one media-source step (or the whole resolution). */
export type MediaResolutionStatus = 'hit' | 'empty' | 'timeout' | 'error' | 'quota' | 'skipped';

/** One traced step in the media-resolution pipeline (mediaTrace). */
export interface ResolutionTraceStep {
  tier: 1 | 2 | 3 | 4;
  source: string;
  status: MediaResolutionStatus;
  candidates: number;
  rejected: Array<{ reason: MediaRejectionReason; id: string }>;
  ms: number;
}
export type ArcStage = 'background' | 'event' | 'outcome';

// ---------------------------------------------------------------------------
// Media resolution instrumentation (docs/media-improvements.md Phase 0).
//
// A ResolutionTrace is created inside resolveMediaForCard() and passed through
// each tier of the cascade. Every tier appends a MediaTraceStep recording how
// many candidates the source returned, which were rejected and why, and how
// long it took. The compact trace is persisted on the card (mediaTrace) and a
// structured line is appended to logs/media_resolution.jsonl for the funnel
// report (scripts/media-funnel-report.ts).
// ---------------------------------------------------------------------------

/**
 * Client-side media engagement signal (docs/media-improvements.md Phase 8).
 * Batched to POST /api/media/signal; aggregated into the asset index.
 */
export interface MediaSignalEvent {
  assetKey: string;
  source?: string;
  tier?: RiffleMediaTier;
  kind?: 'video' | 'image';
  type: 'media_view' | 'media_fail' | 'media_report' | 'media_retry' | 'media_complete';
  dwellMs?: number;
  completed?: boolean;
  loopCount?: number;
  cardId?: string;
  title?: string;
  deviceId?: string;
}

/** Terminal status of a single tier/source during one resolution. */
export type MediaOutcome =
  | 'hit' // a candidate was accepted from this source
  | 'empty' // the source ran and returned nothing acceptable
  | 'timeout' // upstream fetch aborted on the timeout
  | 'error' // upstream fetch / parse failed
  | 'quota' // skipped due to YouTube quota / rate-limit / budget
  | 'skipped' // not run (no API key, not gated in, etc.)

/** Why a specific candidate was dropped by a hard gate. */
export type MediaRejectionReason =
  | 'license' // non-permissive license
  | 'resolution' // below the resolution floor
  | 'relevance_name' // name-coverage gate failed
  | 'relevance_topical' // topical-precision gate failed
  | 'commercial' // promo/commercial blocklist match
  | 'duration' // outside the duration window
  | 'dead' // in the failure log
  | 'reported' // in the reported-media store
  | 'blocked' // manually blocked id
  | 'not_gated' // source not applicable to this topic (e.g. NASA non-space)
  | 'visual' // visual-score gate failed (screens/graphics, not a real photo)
  // --- Adapter-internal gates (BUG-2026-12-10T19-30-00Z): the YouTube adapter
  // counts its own per-item drops by gate so an all-dropped search is
  // diagnosable from the trace instead of a bare `candidates: 0`.
  | 'farm' // content-farm channel signal (templated titles)
  | 'missing_detail' // search returned an id videos.list did not detail
  | 'audio_language' // defaultAudioLanguage is not English (R8)
  | 'embeddable' // status.embeddable === false — cannot be shown (t_8005c6a8)
  | 'region_restricted' // status.regionRestriction present, any shape (t_8005c6a8)
  | 'slop' // AI-slop / clickbait heuristics (R8)
  | 'min_views' // below YOUTUBE_MIN_VIEWS (R8)
  | 'channel_floor' // channel below subscriber/age floor (R9)
  | 'judge'; // dropped by the Gemini video judge (R10)

export interface MediaTraceStep {
  tier: RiffleMediaTier;
  source: string;
  status: MediaOutcome;
  /** Raw number of items the source returned before gating. */
  candidates: number;
  /** Which candidates were dropped and why (truncated when persisted).
   *  Adapter gate-counter entries carry `count` (how many candidates the
   *  gate dropped) with `id` set to the gate name. */
  rejected: { reason: MediaRejectionReason; id: string; count?: number }[];
  /** Wall-clock milliseconds this tier took. */
  ms: number;
}

export interface MediaTrace {
  title: string;
  category: string;
  /** 'ingest' (background, generous timeouts) | 'interactive' (user waiting). */
  mode: 'ingest' | 'interactive';
  /** The media type the card ultimately got. */
  outcome: RiffleMediaType;
  finalTier?: RiffleMediaTier;
  finalSource?: string;
  /** Total wall-clock milliseconds for the whole resolution. */
  totalMs: number;
  steps: MediaTraceStep[];
  /**
   * Log-line attribution, stamped by `appendResolutionTraceLog()` (the single
   * writer) — never set on the compact trace persisted on a card.
   * `caller`: which resolution path wrote the line ('resolver' = card
   * resolution, 'gap-search' = candidate-list search for gap fills);
   * `pid`: the writing process, so concurrent instances sharing a log are
   * attributable (BUG-2026-12-11T14-00-00Z).
   */
  caller?: 'resolver' | 'gap-search';
  pid?: number;
}

// ---------------------------------------------------------------------------
// Unified media candidate model (docs/media-improvements.md Phase 2.2).
//
// Every source adapter returns MediaCandidate[] with RAW features; hard gates
// and scoring happen once, in server/mediaScoring.ts, so the cascade stays
// small and every source is judged by the same rules.
// ---------------------------------------------------------------------------

export interface MediaCandidate {
  source: string; // 'verified' | 'commons' | 'nasa' | 'youtube' | 'smithsonian' | 'wikipedia' | ... (adapter id)
  tier: RiffleMediaTier;
  kind: 'video' | 'image';
  url: string;
  thumbnailUrl?: string;
  width?: number;
  height?: number;
  durationSec?: number;
  title: string;
  description?: string;
  categories?: string[];
  license: string;
  attribution: string;
  features: {
    relevance: number; // 0..1
    quality: number; // 0..1
    visual: number; // 0..1 (interestingness)
    freshness?: number; // 0..1
  };
  provenance: { query: string; rung: number; rank: number };
  /** Canonical identity keys used for dead/reported checks and the asset index. */
  keys: string[];
  /** YouTube-only: the video id (canonical `yt:<id>` is in keys). */
  youtubeVideoId?: string;
  /** YouTube-only: license mode the candidate was found under (Phase 5.1). */
  licenseMode?: 'embeddable';
  /** Optional 0..1 relevance/quality score returned by the video judge (R10). */
  judgeScore?: number;
}

/** The topic profile every adapter is routed against (Phase 6.0). */
export interface TopicProfile {
  title: string;
  category: string;
  /** Normalized query ladder (Phase 2.1). */
  clean: string;
  disambiguator?: string;
  tokens: string[];
  aliases: string[];
  /** Article extract used for topical/semantic relevance. */
  summary?: string;
  /** Wikidata entity (Phase 3). */
  qid?: string;
  instanceOf?: string[];
  commonsCategory?: string;
  /** Entity's own Commons media (Phase 3.2) — highest-precision direct lookup. */
  p18Image?: string;
  p10Video?: string;
  /** Entity `depicts` (P180) labels — a structured search signal (Phase 3.2). */
  depicts?: string[];
  /** Expected-impressions signal; gates expensive sources (Phase 5.2). */
  youtubePriority?: number;
}

export interface RiffleCard {
  id: string;            // SHA-256 hash of (Wikipedia Page Title + Section Index)
  title: string;         // Clean plain-text article title
  sourceUrl: string;     // URL linking back to the source Wikipedia page
  imageUrl?: string;     // Main preview image URL metadata (if available)
  mediaType: RiffleMediaType; // 'video' | 'image' | 'text_dominant'
  mediaTier?: RiffleMediaTier; // Tier 1: Wikimedia, Tier 2: NASA, Tier 3: YouTube, Tier 4: Image
  mediaSource?: string;  // e.g. 'Wikimedia Commons', 'NASA Image & Video Library', 'youtube'
  videoUrl?: string;     // Direct .mp4 or .webm stream URL for native inline loop (Tiers 1 & 2)
  videoThumbnailUrl?: string; // Poster / preview frame
  youtubeVideoId?: string; // YouTube embed video ID (Tier 3)
  /** Embed start window (seconds) — the card-friendly slice R2 requires. */
  youtubeStart?: number;
  aspectRatio?: string;  // e.g. '16/9', '16/10'
  hookSection: RiffleHookSection;
  metadata: RiffleCardMetadata;
  facts: RiffleFact[]; // Structured fact extractions for horizontal swipe
  // Flowing deck (docs/v2/chunking-rules.md §B): ordered 20–60-word cards that
  // read as a continuous narrative. Optional so older persisted cards work.
  deck?: DeckCard[];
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
  contentNote?: string | null;
  /**
   * Dispute kicker for the deck (V1 §5.2 / gap F-02). The client renders
   * `card.disputeLabel`; the harvest historically only wrote the value to
   * `metadata.disputeLabel`, so pool topics lost the Myth/Legend/Disputed
   * badge. Both are written from now on.
   */
  disputeLabel?: 'Legend' | 'Disputed' | 'Myth';
  leadAttribution?: string;
  focusTag?: string;
  citationsCount?: number;
  globalDailyReaders?: number;
  addedAt?: string;
  qualityVersion?: number;
  topicQualityScore?: number;
  // Content Sourcing provenance (docs/content_sourcing_prd.md §3.2): the
  // passage's license, and its word count (40–70 window, never trimmed).
  license?: string;
  licenseUrl?: string;
  wordCount?: number;
  /** ISO timestamp of when the passage was sourced from its origin. */
  sourcedAt?: string;
  // Media-resolution instrumentation (docs/media-improvements.md Phase 0).
  // All optional so old persisted cards keep working; backfilled on re-resolve.
  /** ISO timestamp of the last media resolution for this card. */
  mediaResolvedAt?: string;
  /** How many times the upgrade pass has re-attempted this card (Phase 1.2). */
  mediaAttempts?: number;
  /** Terminal outcome of the last resolution (hit/empty/timeout/error/quota/skipped). */
  mediaLastOutcome?: MediaOutcome;
  /** Why a card is text-dominant: forced 'cadence' vs genuine 'no_media' miss. */
  pacingReason?: 'cadence' | 'no_media';
  /** Compact, truncated resolution trace for the funnel report. */
  mediaTrace?: MediaTrace;
  /** Epoch ms of the next scheduled weak-media upgrade attempt (Phase 1.2). */
  nextUpgradeAt?: number;
  /** Wikidata entity id (QID) resolved for this topic (Phase 3). */
  qid?: string;
  /** Wikidata `instance of` (P31) QIDs — the entity-type routing signal (Phase 3/6). */
  instanceOf?: string[];
  /** Higher = the card is expected to earn more impressions; gates YouTube spend (Phase 5.2). */
  youtubePriority?: number;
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
  goDeeper: number; // go_deeper_open (+ related-topic trail clicks)
  saves: number; // topic_save
  shares: number; // share
  positiveFeedback: number; // more_like_this
  negativeFeedback: number; // less_like_this
  // Distinct devices that have seen the card, and those that returned (>=2
  // visits) — the inputs for the return-visit rate.
  visitors: number;
  returnVisitors: number;
  // Active reading engagement (docs/v2/phase_3 task 1): the V1 rule makes
  // dwell a primary ranking signal — hook slide held >= 3s, and the
  // accumulated active reading time (clamped per sample at 45s in scoring).
  hookViewed3s: number;
  activeDwellMs: number;
  dwellSamples: number;
  // External source clicks (WIKI_CLICK / SOURCE_CLICK / CITATION_CLICK) —
  // small quality weight per ADR-0003; still excluded from DCR.
  sourceClicks: number;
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
  relatedTopicClicks?: number;
  longDwells?: number;
  quickSkips?: number;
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
  daySourceClicks: number;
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
  // Unified internal ranking audit fields (0–100 scale, server-side only)
  unifiedScore?: number;
  unifiedTrendBase?: number;
  unifiedTrendBonus?: number;
  unifiedTrendScore?: number;
  unifiedQualityScore?: number;
  unifiedPersonalScore?: number;
  unifiedRampU?: number;
  unifiedSubcategoryScore?: number;
  unifiedGroupScore?: number;
  unifiedCategoryQuota?: number;
  unifiedActiveSources?: string[];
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
  /**
   * Active reading dwell (docs/v2/phase_3 task 1) — V1 makes dwell a primary
   * signal. The input is calibrated engagement (hook_viewed_3s conversion +
   * normalized per-card active dwell), NOT raw time-in-app: a visitor who
   * opens and reads earns it, idle tabs do not.
   */
  dwell: number;
  /**
   * External source clicks (WIKI/SOURCE/CITATION) — ADR-0003: a small
   * positive signal that a reader clicked through to a source. Excluded
   * from DCR; deliberately small so outbound behavior never outranks
   * in-app depth.
   */
  sourceClicks: number;
}

/**
 * Topic-selection filter (ADR-0013, plan §5.2). STRICT canonical matching:
 * `groups` selects whole narrative groups; `categories` refines a group to
 * specific canonical `DISCOVERY_CATEGORIES` names. A group with no entry — or
 * an empty one — is selected unrefined (all of its cards). `groups: []`
 * means "show everything" (§5.7) and is treated as no filter at all.
 */
export interface TopicFilter {
  groups: NarrativeGroup[];
  categories?: Partial<Record<NarrativeGroup, string[]>>;
}

/** ADR-0013 §5.7: end-of-picks data for an exhausted filtered feed (e12s05). */
export interface FeedExhaustion {
  /** Groups with ≥1 serving card right now — data-driven quick-add chips (D11). */
  groupsWithCards: NarrativeGroup[];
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
  // V1 shared-link landing (docs/v2/phase_3 task 2): when the user opens the
  // app from `/?t=<topicId>`, pin the shared topic at slot 0 and move
  // Today's Topic down to slot 1.
  sharedTopicId?: string;
  // ADR-0013 (plan §5.2): the reader's topic selection. Strict canonical
  // matching, applied before scoring; absent or `groups: []` = unfiltered.
  topicFilter?: TopicFilter;
  // Section 5 category cadence: the display categories of the last few topics
  // already in the client's feed (oldest → newest). The variety guard treats
  // them as a virtual prefix so a new batch never opens with the same category
  // as the feed's current tail.
  tailCategories?: string[];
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
    videoCount?: number;
    returnedCount: number;
  };
  /** ADR-0013 §5.7: present only when an ACTIVE topic filter served nothing. */
  exhaustion?: FeedExhaustion;
}
