CREATE TABLE "offline_diagram_checks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"client_check_id" uuid NOT NULL,
	"diagram_id" uuid NOT NULL,
	"correct_count" integer NOT NULL,
	"total_count" integer NOT NULL,
	"checked_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "offline_diagram_checks" ADD CONSTRAINT "offline_diagram_checks_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "offline_diagram_checks" ADD CONSTRAINT "offline_diagram_checks_diagram_id_diagrams_id_fk" FOREIGN KEY ("diagram_id") REFERENCES "public"."diagrams"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "offline_diagram_checks_client_uq" ON "offline_diagram_checks" USING btree ("user_id","client_check_id");