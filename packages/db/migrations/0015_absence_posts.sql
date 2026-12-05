CREATE TABLE "absence_posts" (
	"message_id" text PRIMARY KEY NOT NULL,
	"version" timestamp with time zone NOT NULL,
	"deleted" boolean DEFAULT false NOT NULL
);
