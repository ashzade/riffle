import { relations } from 'drizzle-orm';
import { boolean, index, integer, pgTable, real, serial, text, timestamp, jsonb } from 'drizzle-orm/pg-core';

// Users table for anonymous device identities
export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  deviceId: text('device_id').notNull().unique(),
  createdAt: timestamp('created_at').defaultNow(),
  lastActiveAt: timestamp('last_active_at').defaultNow(),
});

// Topics harvested from Wikipedia / verified collections (permanent archive)
export const topics = pgTable(
  'topics',
  {
    id: text('id').primaryKey(), // e.g. wiki slug or generated unique id
    title: text('title').notNull(),
    category: text('category').notNull(),
    tags: jsonb('tags').$type<string[]>(),
    extract: text('extract'),
    sectionTitle: text('section_title'),
    wordCount: integer('word_count').default(0),
    sectionCount: integer('section_count').default(0),
    mediaUrl: text('media_url'),
    mediaType: text('media_type'),
    mediaSource: text('media_source'),
    sourceName: text('source_name'),
    sourceLabel: text('source_label'),
    sourceUrl: text('source_url'),
    disputeLabel: text('dispute_label'), // 'Legend' | 'Disputed' | 'Myth' | null
    chapters: jsonb('chapters'), // Ordered full-article H2/H3 chapters for Keep Reading
    // Related-topics graph (docs/riffle-improvements.md §3)
    relatedTopicIds: text('related_topic_ids').array(),
    metadata: jsonb('metadata'),
    publishedAt: timestamp('published_at').defaultNow(),
    retiredAt: timestamp('retired_at'),
    createdAt: timestamp('created_at').defaultNow(),
  },
  (table) => [
    index('topics_published_at_idx').on(table.publishedAt),
    index('topics_retired_at_idx').on(table.retiredAt),
  ]
);

// Ordered post-deck article chapters for Keep Reading pagination
export const topicChapters = pgTable(
  'topic_chapters',
  {
    id: text('id').primaryKey(),
    topicId: text('topic_id')
      .references(() => topics.id)
      .notNull(),
    chapterIndex: integer('chapter_index').notNull(),
    sectionTitle: text('section_title').notNull(),
    passages: jsonb('passages').$type<string[]>().notNull(),
    mediaUrl: text('media_url'),
    mediaType: text('media_type'),
    mediaAttribution: text('media_attribution'),
    createdAt: timestamp('created_at').defaultNow(),
  },
  (table) => [index('topic_chapters_topic_idx').on(table.topicId, table.chapterIndex)]
);

// Globally pinned featured topic per UTC day (Today's topic, Slot 0)
export const dailyFeatures = pgTable('daily_features', {
  featureDate: text('feature_date').primaryKey(), // YYYY-MM-DD (UTC)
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
  eventType: text('event_type').notNull(), // 'IMPRESSION', 'SWIPE', 'DWELL', 'HOOK_VIEWED_3S', 'KEEP_READING', 'TOPIC_SAVE', etc.
  dwellMs: integer('dwell_ms'),
  hookViewed3s: boolean('hook_viewed_3s'),
  sessionId: text('session_id'),
  refShare: text('ref_share'),
  metadata: jsonb('metadata'),
  createdAt: timestamp('created_at').defaultNow(),
});

// Saved / offline bookmarked topics (device-scoped)
export const userBookmarks = pgTable(
  'user_bookmarks',
  {
    id: serial('id').primaryKey(),
    deviceId: text('device_id').notNull(),
    topicId: text('topic_id')
      .references(() => topics.id)
      .notNull(),
    savedAt: timestamp('saved_at').defaultNow(),
    createdAt: timestamp('created_at').defaultNow(),
  },
  (table) => [index('user_bookmarks_device_idx').on(table.deviceId, table.topicId)]
);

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

// Relationships
export const topicsRelations = relations(topics, ({ many }) => ({
  cards: many(cards),
  chaptersList: many(topicChapters),
  bookmarks: many(userBookmarks),
  dailyFeatures: many(dailyFeatures),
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
