CREATE TABLE "sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"guild_id" text NOT NULL,
	"channel_id" text NOT NULL,
	"message_channel_id" text NOT NULL,
	"message_id" text,
	"status" text NOT NULL,
	"settings" jsonb NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"listened_ms" bigint NOT NULL,
	"resumed_at" timestamp with time zone,
	"plays" jsonb NOT NULL,
	"log" jsonb NOT NULL,
	"end_reason" text,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sounds" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"guild_id" text NOT NULL,
	"name" text NOT NULL,
	"duration_ms" integer NOT NULL,
	"audio" "bytea" NOT NULL,
	"uploaded_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "sessions_one_open_per_guild" ON "sessions" USING btree ("guild_id") WHERE "sessions"."status" <> 'ended';--> statement-breakpoint
CREATE INDEX "sessions_guild_started" ON "sessions" USING btree ("guild_id","started_at");--> statement-breakpoint
CREATE UNIQUE INDEX "sounds_guild_name_unique" ON "sounds" USING btree ("guild_id",lower("name"));