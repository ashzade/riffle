CREATE TABLE "cards" (
	"id" text PRIMARY KEY NOT NULL,
	"topic_id" text NOT NULL,
	"card_type" text NOT NULL,
	"content" jsonb NOT NULL,
	"total_impressions" integer DEFAULT 0 NOT NULL,
	"total_swipes" integer DEFAULT 0 NOT NULL,
	"engagement_score" real DEFAULT 0.5 NOT NULL,
	"final_rank_score" real DEFAULT 0.5 NOT NULL,
	"updated_at" timestamp DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE "feed_decisions" (
	"id" serial PRIMARY KEY NOT NULL,
	"device_id" text NOT NULL,
	"card_id" text NOT NULL,
	"title" text,
	"slot_index" integer NOT NULL,
	"global_quality" real NOT NULL,
	"personal_relevance" real NOT NULL,
	"final_score" real NOT NULL,
	"reason" text,
	"cold_start" boolean DEFAULT false NOT NULL,
	"created_at" timestamp DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE "telemetry_events" (
	"id" serial PRIMARY KEY NOT NULL,
	"device_id" text NOT NULL,
	"card_id" text,
	"topic_id" text,
	"event_type" text NOT NULL,
	"dwell_ms" integer,
	"metadata" jsonb,
	"created_at" timestamp DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE "topics" (
	"id" text PRIMARY KEY NOT NULL,
	"title" text NOT NULL,
	"category" text NOT NULL,
	"extract" text,
	"section_title" text,
	"word_count" integer DEFAULT 0,
	"section_count" integer DEFAULT 0,
	"media_url" text,
	"media_type" text,
	"media_source" text,
	"related_topic_ids" text[],
	"metadata" jsonb,
	"created_at" timestamp DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE "user_bookmarks" (
	"id" serial PRIMARY KEY NOT NULL,
	"device_id" text NOT NULL,
	"topic_id" text NOT NULL,
	"created_at" timestamp DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" serial PRIMARY KEY NOT NULL,
	"device_id" text NOT NULL,
	"created_at" timestamp DEFAULT now(),
	"last_active_at" timestamp DEFAULT now(),
	CONSTRAINT "users_device_id_unique" UNIQUE("device_id")
);
--> statement-breakpoint
ALTER TABLE "cards" ADD CONSTRAINT "cards_topic_id_topics_id_fk" FOREIGN KEY ("topic_id") REFERENCES "public"."topics"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_bookmarks" ADD CONSTRAINT "user_bookmarks_topic_id_topics_id_fk" FOREIGN KEY ("topic_id") REFERENCES "public"."topics"("id") ON DELETE no action ON UPDATE no action;