CREATE TYPE "public"."venue_representative_status" AS ENUM('pending', 'approved');--> statement-breakpoint
ALTER TYPE "public"."notification_kind" ADD VALUE 'venue_owner_granted';--> statement-breakpoint
ALTER TYPE "public"."notification_kind" ADD VALUE 'venue_access_requested';--> statement-breakpoint
ALTER TYPE "public"."notification_kind" ADD VALUE 'venue_access_granted';--> statement-breakpoint
ALTER TYPE "public"."notification_kind" ADD VALUE 'venue_access_declined';--> statement-breakpoint
ALTER TYPE "public"."notification_kind" ADD VALUE 'venue_access_revoked';--> statement-breakpoint
CREATE TABLE "venue_representatives" (
	"venue_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"status" "venue_representative_status" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"decided_at" timestamp with time zone,
	CONSTRAINT "venue_representatives_venue_id_user_id_pk" PRIMARY KEY("venue_id","user_id")
);
--> statement-breakpoint
ALTER TABLE "venues" ADD COLUMN "owner_id" uuid;--> statement-breakpoint
ALTER TABLE "venue_representatives" ADD CONSTRAINT "venue_representatives_venue_id_venues_id_fk" FOREIGN KEY ("venue_id") REFERENCES "public"."venues"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "venue_representatives" ADD CONSTRAINT "venue_representatives_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "venue_representatives_user_idx" ON "venue_representatives" USING btree ("user_id");--> statement-breakpoint
ALTER TABLE "venues" ADD CONSTRAINT "venues_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "venues_owner_idx" ON "venues" USING btree ("owner_id");