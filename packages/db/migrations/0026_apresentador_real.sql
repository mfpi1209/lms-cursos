CREATE TABLE "presenter_captures" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"name" text NOT NULL,
	"status" text DEFAULT 'awaiting_generation' NOT NULL,
	"photos" jsonb NOT NULL,
	"voice_asset_id" text NOT NULL,
	"voice_duration_seconds" real NOT NULL,
	"consent_name" text NOT NULL,
	"consent_mode" text NOT NULL,
	"consent_at" timestamp with time zone NOT NULL,
	"consent_term_version" text NOT NULL,
	"consent_term_sha256" text NOT NULL,
	"registered_by" text NOT NULL,
	"generation" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "presenter_captures" ADD CONSTRAINT "presenter_captures_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "presenter_captures" ADD CONSTRAINT "presenter_captures_voice_asset_id_assets_id_fk" FOREIGN KEY ("voice_asset_id") REFERENCES "public"."assets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "presenter_captures" ADD CONSTRAINT "presenter_captures_registered_by_user_id_fk" FOREIGN KEY ("registered_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "presenter_captures_workspace_idx" ON "presenter_captures" USING btree ("workspace_id","created_at");