import { relations } from 'drizzle-orm';
import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  real,
  serial,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

// Users table for anonymous device identities
export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  deviceId: text('device_id').notNull().unique(),
  createdAt: timestamp('created_at').defaultNow(),
  lastActiveAt: timestamp('last_active_at').defaultNow(),
});

// Topics harvested from Wikipedia / verified collections
export const topics = pgTable('topics', {
  id: text('id').primaryKey(), // e.g. wiki slug or generated unique id
  title: text('title').notNull(),
  category: text('category').notNull(),
  extract: text('extract'),
  sectionTitle: text('section_title'),
  wordCount: integer('word_count').default(0),
  sectionCount: integer('section_count').default(0),
  mediaUrl: text('media_url'),
  mediaType: text('media_type'),
  mediaSource: text('media_source'),
  // Related-topics graph (docs/riffle-improvements.md §3)
  relatedTopicIds: text('related_topic_ids').array(),
  // Archive provenance (docs/v2/phase_1): display name of the originating
  // source ('Wikipedia', 'Cleveland Museum of Art', 'NASA APOD', …) and the
  // short label rendered on source links ('Wiki', 'CMA', 'APOD', …).
  sourceName: text('source_name'),
  sourceLabel: text('source_label'),
  sourceUrl: text('source_url'),
  // Disputed-claim label (docs/v2/phase_2): 'Legend' | 'Disputed' | 'Myth' | null
  disputeLabel: text('dispute_label'),
  // Sensitive-subject advisory (V1 §6.3): non-null when factual violence, atrocity, or death is covered
  contentNote: text('content_note'),
  tags: text('tags').array(),
  metadata: jsonb('metadata'),
  // When the topic entered the permanent archive (docs/v2/phase_1). Indexed
  // for "new since last visit" queries (Phase 3 funnel telemetry).
  publishedAt: timestamp('published_at').defaultNow(),
  // Soft retirement (docs/v2/phase_1): a retired topic is never evicted —
  // shared `/?t=<id>` links resolve to a structured retired payload instead
  // of a 404. Indexed for active-topic feed queries (`retiredAt IS NULL`).
  retiredAt: timestamp('retired_at'),
  createdAt: timestamp('created_at').defaultNow(),
}, (
  t,
) => ({
  publishedAtIdx: index('idx_topics_published_at').on(t.publishedAt),
  retiredAtIdx: index('idx_topics_retired_at').on(t.retiredAt),
}));

/**
 * Initial deck slides for a topic (docs/v2/phase_1): the hook, the fact
 * cards, and the end-of-deck summary, stored per-slide so the feed can
 * assemble a topic's opening deck deterministically from Postgres.
 */
export const topicCards = pgTable(
  'topic_cards',
  {
    id: serial('id').primaryKey(),
    topicId: text('topic_id')
      .references(() => topics.id, { onDelete: 'cascade' })
      .notNull(),
    slideIndex: integer('slide_index').notNull(),
    // 'hook' | 'fact' | 'summary'
    cardType: text('card_type').notNull(),
    headline: text('headline'),
    body: text('body'),
    // 'image' | 'video' | 'none'
    mediaType: text('media_type'),
    mediaUrl: text('media_url'),
    mediaAttribution: text('media_attribution'),
    quote: text('quote'),
    sourceLabel: text('source_label'),
    sourceUrl: text('source_url'),
  },
  (t) => ({
    topicSlideUnique: uniqueIndex('uq_topic_cards_topic_slide').on(t.topicId, t.slideIndex),
  }),
);

/**
 * Ordered post-deck article continuations (docs/v2/phase_1): chapter-style
 * sections streamed by `/api/topics/:id/chapters` so the full article is
 * never loaded into the feed up front.
 */
export const topicChapters = pgTable(
  'topic_chapters',
  {
    id: serial('id').primaryKey(),
    topicId: text('topic_id')
      .references(() => topics.id, { onDelete: 'cascade' })
      .notNull(),
    chapterIndex: integer('chapter_index').notNull(),
    sectionTitle: text('section_title'),
    passages: jsonb('passages').$type<string[]>(),
    mediaUrl: text('media_url'),
    mediaType: text('media_type'),
    mediaAttribution: text('media_attribution'),
  },
  (t) => ({
    topicChapterUnique: uniqueIndex('uq_topic_chapters_topic_chapter').on(t.topicId, t.chapterIndex),
  }),
);

/**
 * Deterministic Today's Topic schedule (docs/v2/phase_1): one featured topic
 * per UTC date, stable across restarts once persisted.
 */
export const dailyFeatures = pgTable('daily_features', {
  featureDate: text('feature_date').primaryKey(), // 'YYYY-MM-DD' (UTC)
  topicId: text('topic_id')
    .references(() => topics.id)
    .notNull(),
  createdAt: timestamp('created_at').defaultNow(),
});

// Content cards delivered to client feeds with PRD ranking metrics
export const cards = pgTable('cards', {
  id: text('id').primaryKey(),
  topicId: text('topic_id')
    .references(() => topics.id)
    .notNull(),
  cardType: text('card_type').notNull(), // 'statement_twist', 'deep_dive_sheet', 'timeline'
  content: jsonb('content').notNull(),
  totalImpressions: integer('total_impressions').default(0).notNull(),
  totalSwipes: integer('total_swipes').default(0).notNull(),
  engagementScore: real('engagement_score').default(0.5).notNull(),
  finalRankScore: real('final_rank_score').default(0.5).notNull(),
  updatedAt: timestamp('updated_at').defaultNow(),
});

// Interaction and DCR telemetry events flushed from in-memory queue
export const telemetryEvents = pgTable('telemetry_events', {
  id: serial('id').primaryKey(),
  deviceId: text('device_id').notNull(),
  cardId: text('card_id'),
  topicId: text('topic_id'),
  eventType: text('event_type').notNull(), // 'IMPRESSION', 'SWIPE', 'DWELL', 'DEEP_DIVE_EXPAND', 'CITATION_CLICK', 'TOPIC_SAVE'
  dwellMs: integer('dwell_ms'),
  // V1 funnel telemetry (docs/v2/phase_3): did the narrative hook stay on
  // screen for >= 3s? which browser session produced the event, and was the
  // session opened from a shared link?
  hookViewed3s: boolean('hook_viewed_3s'),
  sessionId: text('session_id'),
  refShare: boolean('ref_share'),
  metadata: jsonb('metadata'),
  createdAt: timestamp('created_at').defaultNow(),
});

// Saved / offline bookmarked topics. Device-scoped (deviceId, topicId) with a
// save timestamp (docs/v2/phase_1: device-only Saved drawer reads these).
export const userBookmarks = pgTable('user_bookmarks', {
  id: serial('id').primaryKey(),
  deviceId: text('device_id').notNull(),
  topicId: text('topic_id')
    .references(() => topics.id)
    .notNull(),
  savedAt: timestamp('saved_at').defaultNow(),
  createdAt: timestamp('created_at').defaultNow(),
});

// Ranking audit trail (docs/riffle-improvements.md §2): one row per
// returned feed card capturing the score components and selection reason so
// ranking outcomes can be audited and dashboarded.
export const feedDecisions = pgTable('feed_decisions', {
  id: serial('id').primaryKey(),
  deviceId: text('device_id').notNull(),
  cardId: text('card_id').notNull(),
  title: text('title'),
  slotIndex: integer('slot_index').notNull(),
  globalQuality: real('global_quality').notNull(),
  personalRelevance: real('personal_relevance').notNull(),
  finalScore: real('final_score').notNull(),
  reason: text('reason'),
  coldStart: boolean('cold_start').default(false).notNull(),
  createdAt: timestamp('created_at').defaultNow(),
});

// Reported-media blocklist (ADR-0008, migrated from the Firestore
// `reported_media` collection): one row per user media report, keyed by the
// deterministic report id (`mediaReportDocId`) so duplicate reports are
// idempotent. The server store (server/reportedMediaStore.ts) merges active
// rows into its in-memory key set at boot; the disk JSON mirror stays.
export const reportedMedia = pgTable(
  'reported_media',
  {
    reportId: text('report_id').primaryKey(),
    mediaId: text('media_id').notNull(),
    mediaUrl: text('media_url'),
    mediaKeys: jsonb('media_keys').$type<string[]>(),
    topicId: text('topic_id'),
    sourceUrl: text('source_url'),
    deviceId: text('device_id'),
    active: boolean('active').default(true).notNull(),
    reportedAt: timestamp('reported_at', { withTimezone: true }).defaultNow(),
  },
  (t) => ({
    activeIdx: index('idx_reported_media_active').on(t.active),
  }),
);

// Human + LLM topic curation evaluations for Riffle Eval Studio (/eval)
export const topicEvaluations = pgTable('topic_evaluations', {
  topicId: text('topic_id').primaryKey(),
  humanVerdict: text('human_verdict'),
  humanDimensions: jsonb('human_dimensions'),
  humanNotes: text('human_notes'),
  humanUpdatedAt: timestamp('human_updated_at', { withTimezone: true }),
  llmVerdict: text('llm_verdict'),
  llmConfidence: real('llm_confidence'),
  llmOverallScore: real('llm_overall_score'),
  llmDimensions: jsonb('llm_dimensions'),
  llmReasoning: text('llm_reasoning'),
  llmMatchedSignals: jsonb('llm_matched_signals'),
  llmSuggestedAction: text('llm_suggested_action'),
  llmModel: text('llm_model'),
  llmPromptVersion: text('llm_prompt_version'),
  llmJudgedAt: timestamp('llm_judged_at', { withTimezone: true }),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

// Key-value settings for Eval Studio (password hash, rubric, calibration snapshot)
export const evalSettings = pgTable('eval_settings', {
  key: text('key').primaryKey(),
  value: jsonb('value').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

// Relationships
export const topicsRelations = relations(topics, ({ many }) => ({
  cards: many(cards),
  bookmarks: many(userBookmarks),
}));

export const cardsRelations = relations(cards, ({ one }) => ({
  topic: one(topics, {
    fields: [cards.topicId],
    references: [topics.id],
  }),
}));

export const userBookmarksRelations = relations(userBookmarks, ({ one }) => ({
  topic: one(topics, {
    fields: [userBookmarks.topicId],
    references: [topics.id],
  }),
}));

export const topicCardsRelations = relations(topicCards, ({ one }) => ({
  topic: one(topics, {
    fields: [topicCards.topicId],
    references: [topics.id],
  }),
}));

export const topicChaptersRelations = relations(topicChapters, ({ one }) => ({
  topic: one(topics, {
    fields: [topicChapters.topicId],
    references: [topics.id],
  }),
}));

export const dailyFeaturesRelations = relations(dailyFeatures, ({ one }) => ({
  topic: one(topics, {
    fields: [dailyFeatures.topicId],
    references: [topics.id],
  }),
}));
