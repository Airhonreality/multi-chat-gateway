CREATE TYPE "public"."chat_kind" AS ENUM('individual', 'group');--> statement-breakpoint
CREATE TYPE "public"."history_import_state" AS ENUM('pending', 'importing', 'complete', 'partial', 'paused', 'failed');--> statement-breakpoint
CREATE TYPE "public"."media_object_status" AS ENUM('uploading', 'stored', 'missing', 'deleted');--> statement-breakpoint
CREATE TYPE "public"."message_origin" AS ENUM('history', 'realtime');--> statement-breakpoint
-- Historial (docs/08 §3.2): valores nuevos de content_type. Los existentes se conservan.
ALTER TYPE "public"."content_type" ADD VALUE 'media';--> statement-breakpoint
ALTER TYPE "public"."content_type" ADD VALUE 'contact';--> statement-breakpoint
ALTER TYPE "public"."content_type" ADD VALUE 'poll';--> statement-breakpoint
ALTER TYPE "public"."content_type" ADD VALUE 'system';--> statement-breakpoint
CREATE TABLE "media_objects" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"object_key" text NOT NULL,
	"sha256" text NOT NULL,
	"mime_type" text NOT NULL,
	"file_size" bigint NOT NULL,
	"status" "media_object_status" DEFAULT 'uploading' NOT NULL,
	"upload_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "media_objects_file_size_nonneg" CHECK (file_size >= 0)
);
--> statement-breakpoint
ALTER TABLE "conversations" ADD COLUMN "chat_jid" text;--> statement-breakpoint
ALTER TABLE "conversations" ADD COLUMN "chat_kind" "chat_kind";--> statement-breakpoint
ALTER TABLE "conversations" ADD COLUMN "chat_display_name" text;--> statement-breakpoint
ALTER TABLE "conversations" ADD COLUMN "history_state" "history_import_state" DEFAULT 'pending' NOT NULL;--> statement-breakpoint
-- channel_id: se añade anulable, se rellena desde la conversación (filas existentes) y solo después
-- se marca NOT NULL. Un ADD COLUMN ... NOT NULL directo falla si la tabla ya tiene filas.
ALTER TABLE "messages" ADD COLUMN "channel_id" uuid;
--> statement-breakpoint
UPDATE "messages" m SET "channel_id" = c."channel_id" FROM "conversations" c WHERE c."id" = m."conversation_id" AND m."channel_id" IS NULL;
--> statement-breakpoint
ALTER TABLE "messages" ALTER COLUMN "channel_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "occurred_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "edited_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "deleted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "quoted_provider_message_id" text;--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "origin" "message_origin" DEFAULT 'realtime' NOT NULL;--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "sender_jid" text;--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "sender_display_name" text;--> statement-breakpoint
ALTER TABLE "media_objects" ADD CONSTRAINT "media_objects_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "media_objects_object_key_unique" ON "media_objects" USING btree ("object_key");--> statement-breakpoint
CREATE UNIQUE INDEX "media_objects_org_sha256_unique" ON "media_objects" USING btree ("organization_id","sha256");--> statement-breakpoint
CREATE INDEX "media_objects_org_status_idx" ON "media_objects" USING btree ("organization_id","status","updated_at");--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_channel_id_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channels"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "conversations_channel_chat_jid_unique" ON "conversations" USING btree ("channel_id","chat_jid") WHERE chat_jid is not null;--> statement-breakpoint
CREATE INDEX "conversations_org_last_message_idx" ON "conversations" USING btree ("organization_id","last_message_at");--> statement-breakpoint
CREATE INDEX "conversations_org_history_state_idx" ON "conversations" USING btree ("organization_id","channel_id","history_state");--> statement-breakpoint
CREATE UNIQUE INDEX "messages_channel_provider_message_unique" ON "messages" USING btree ("channel_id","provider_message_id") WHERE provider_message_id is not null;--> statement-breakpoint
CREATE INDEX "messages_channel_quoted_idx" ON "messages" USING btree ("channel_id","quoted_provider_message_id") WHERE quoted_provider_message_id is not null;
--> statement-breakpoint
-- Aislamiento por organización para media_objects, igual que el resto de tablas de negocio
-- (0001_rls_tenant_isolation.sql, docs/02 §11). Sin GRANT, app_user no podría leer la tabla.
GRANT SELECT, INSERT, UPDATE, DELETE ON media_objects TO app_user;
--> statement-breakpoint
ALTER TABLE media_objects ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE media_objects FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON media_objects FOR ALL
  USING (organization_id = app_current_org())
  WITH CHECK (organization_id = app_current_org());
