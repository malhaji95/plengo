ALTER TABLE "lessons" ADD COLUMN "is_hidden" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "units" ADD COLUMN "is_hidden" boolean DEFAULT false NOT NULL;