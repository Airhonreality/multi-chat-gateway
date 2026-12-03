CREATE TABLE "history_import_progress" (
	"organization_id" uuid NOT NULL,
	"channel_id" uuid NOT NULL,
	"progress" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"pending_control" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "history_import_progress_organization_id_channel_id_pk" PRIMARY KEY("organization_id","channel_id")
);
--> statement-breakpoint
ALTER TABLE "history_import_progress" ADD CONSTRAINT "history_import_progress_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "history_import_progress" ADD CONSTRAINT "history_import_progress_channel_id_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channels"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
-- Aislamiento por organización, igual que media_objects (0007). Sin GRANT, app_user no podría leer.
GRANT SELECT, INSERT, UPDATE, DELETE ON history_import_progress TO app_user;
--> statement-breakpoint
ALTER TABLE history_import_progress ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE history_import_progress FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON history_import_progress FOR ALL
  USING (organization_id = app_current_org())
  WITH CHECK (organization_id = app_current_org());
