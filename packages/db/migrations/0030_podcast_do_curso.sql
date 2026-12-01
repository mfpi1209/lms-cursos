CREATE TYPE "public"."podcast_job_status" AS ENUM('queued', 'running', 'succeeded', 'failed', 'canceled');--> statement-breakpoint
ALTER TYPE "public"."agent_task" ADD VALUE 'podcast_script';--> statement-breakpoint
CREATE TABLE "course_podcast_jobs" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"course_id" text NOT NULL,
	"status" "podcast_job_status" DEFAULT 'queued' NOT NULL,
	"phase" text DEFAULT 'waiting' NOT NULL,
	"provider" text DEFAULT 'elevenlabs' NOT NULL,
	"script_hash" text NOT NULL,
	"input" jsonb NOT NULL,
	"parts" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"total_chars" integer DEFAULT 0 NOT NULL,
	"charged_chars" integer DEFAULT 0 NOT NULL,
	"cost_estimated_usd" real,
	"credits_estimated" integer,
	"cost_actual_usd" real,
	"credits_actual" integer,
	"simulated" integer DEFAULT 0 NOT NULL,
	"output_asset_id" text,
	"duration_seconds" real,
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	"resumable" integer DEFAULT 0 NOT NULL,
	"approved_by" text NOT NULL,
	"approved_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "course_podcast_jobs" ADD CONSTRAINT "course_podcast_jobs_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "course_podcast_jobs" ADD CONSTRAINT "course_podcast_jobs_course_id_courses_id_fk" FOREIGN KEY ("course_id") REFERENCES "public"."courses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "course_podcast_jobs" ADD CONSTRAINT "course_podcast_jobs_output_asset_id_assets_id_fk" FOREIGN KEY ("output_asset_id") REFERENCES "public"."assets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "course_podcast_jobs" ADD CONSTRAINT "course_podcast_jobs_approved_by_user_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "course_podcast_jobs_course_idx" ON "course_podcast_jobs" USING btree ("course_id","created_at");--> statement-breakpoint
CREATE INDEX "course_podcast_jobs_status_idx" ON "course_podcast_jobs" USING btree ("status");--> statement-breakpoint
CREATE UNIQUE INDEX "course_podcast_jobs_open_uq" ON "course_podcast_jobs" USING btree ("course_id") WHERE status in ('queued','running');