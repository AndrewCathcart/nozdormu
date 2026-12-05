CREATE TABLE "absence_channels" (
	"channel_id" text PRIMARY KEY NOT NULL,
	"watched_since" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "absence_posts" (
	"message_id" text PRIMARY KEY NOT NULL,
	"channel_id" text NOT NULL,
	"version" timestamp with time zone NOT NULL,
	"claimed_at" timestamp with time zone NOT NULL,
	"attempts" integer DEFAULT 1 NOT NULL,
	"finished_version" timestamp with time zone,
	"has_rows" boolean DEFAULT false NOT NULL,
	"deleted" boolean DEFAULT false NOT NULL,
	"reply_id" text
);
