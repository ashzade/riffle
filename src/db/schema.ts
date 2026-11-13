import { relations } from 'drizzle-orm';
import { boolean, integer, pgTable, real, serial, text, timestamp, jsonb } from 'drizzle-orm/pg-core';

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
  // Related-topics graph (docs/smartscroll-improvements.md §3)
  relatedTopicIds: text('related_topic_ids').array(),
  metadata: jsonb('metadata'),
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
  metadata: jsonb('metadata'),
  createdAt: timestamp('created_at').defaultNow(),
});

// Saved / offline bookmarked topics
export const userBookmarks = pgTable('user_bookmarks', {
  id: serial('id').primaryKey(),
  deviceId: text('device_id').notNull(),
  topicId: text('topic_id')
    .references(() => topics.id)
    .notNull(),
  createdAt: timestamp('created_at').defaultNow(),
});

// Ranking audit trail (docs/smartscroll-improvements.md §2): one row per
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
