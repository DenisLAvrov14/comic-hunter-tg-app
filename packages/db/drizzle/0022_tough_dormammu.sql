ALTER TABLE "events" ADD COLUMN "languages" jsonb DEFAULT '["ru"]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "chat_title_auto" boolean DEFAULT false NOT NULL;