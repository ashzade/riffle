CREATE TABLE "daily_features" (
	"feature_date" text PRIMARY KEY NOT NULL,
	"topic_id" text NOT NULL,
	"created_at" timestamp DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE "topic_cards" (
	"id" serial PRIMARY KEY NOT NULL,
	"topic_id" text NOT NULL,
	"slide_index" integer NOT NULL,
	"card_type" text NOT NULL,
	"headline" text,
	"body" text,
	"media_type" text,
	"media_url" text,
	"media_attribution" text,
	"quote" text,
	"source_label" text,
	"source_url" text
);
--> statement-breakpoint
CREATE TABLE "topic_chapters" (
	"id" serial PRIMARY KEY NOT NULL,
	"topic_id" text NOT NULL,
	"chapter_index" integer NOT NULL,
	"section_title" text,
	"passages" jsonb,
	"media_url" text,
	"media_type" text,
	"media_attribution" text
);
--> statement-breakpoint
ALTER TABLE "telemetry_events" ADD COLUMN "hook_viewed_3s" boolean;--> statement-breakpoint
ALTER TABLE "telemetry_events" ADD COLUMN "session_id" text;--> statement-breakpoint
ALTER TABLE "telemetry_events" ADD COLUMN "ref_share" boolean;--> statement-breakpoint
ALTER TABLE "topics" ADD COLUMN "source_name" text;--> statement-breakpoint
ALTER TABLE "topics" ADD COLUMN "source_label" text;--> statement-breakpoint
ALTER TABLE "topics" ADD COLUMN "source_url" text;--> statement-breakpoint
ALTER TABLE "topics" ADD COLUMN "dispute_label" text;--> statement-breakpoint
ALTER TABLE "topics" ADD COLUMN "tags" text[];--> statement-breakpoint
ALTER TABLE "topics" ADD COLUMN "published_at" timestamp DEFAULT now();--> statement-breakpoint
ALTER TABLE "topics" ADD COLUMN "retired_at" timestamp;--> statement-breakpoint
ALTER TABLE "user_bookmarks" ADD COLUMN "saved_at" timestamp DEFAULT now();--> statement-breakpoint
ALTER TABLE "daily_features" ADD CONSTRAINT "daily_features_topic_id_topics_id_fk" FOREIGN KEY ("topic_id") REFERENCES "public"."topics"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "topic_cards" ADD CONSTRAINT "topic_cards_topic_id_topics_id_fk" FOREIGN KEY ("topic_id") REFERENCES "public"."topics"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "topic_chapters" ADD CONSTRAINT "topic_chapters_topic_id_topics_id_fk" FOREIGN KEY ("topic_id") REFERENCES "public"."topics"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_topic_cards_topic_slide" ON "topic_cards" USING btree ("topic_id","slide_index");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_topic_chapters_topic_chapter" ON "topic_chapters" USING btree ("topic_id","chapter_index");--> statement-breakpoint
CREATE INDEX "idx_topics_published_at" ON "topics" USING btree ("published_at");--> statement-breakpoint
CREATE INDEX "idx_topics_retired_at" ON "topics" USING btree ("retired_at");