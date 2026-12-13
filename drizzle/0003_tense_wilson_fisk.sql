CREATE TABLE "reported_media" (
	"report_id" text PRIMARY KEY NOT NULL,
	"media_id" text NOT NULL,
	"media_url" text,
	"media_keys" jsonb,
	"topic_id" text,
	"source_url" text,
	"device_id" text,
	"active" boolean DEFAULT true NOT NULL,
	"reported_at" timestamp with time zone DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX "idx_reported_media_active" ON "reported_media" USING btree ("active");