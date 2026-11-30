CREATE TYPE "public"."gateway_command_status" AS ENUM('queued', 'delivered', 'sent', 'unknown', 'rejected', 'cancelled');--> statement-breakpoint
CREATE TABLE "gateway_commands" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"channel_id" uuid NOT NULL,
	"gateway_id" uuid NOT NULL,
	"jid" text NOT NULL,
	"text" text,
	"status" "gateway_command_status" DEFAULT 'queued' NOT NULL,
	"provider_message_id" text,
	"error_code" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"delivered_at" timestamp with time zone,
	"acked_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "gateway_commands" ADD CONSTRAINT "gateway_commands_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gateway_commands" ADD CONSTRAINT "gateway_commands_channel_id_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channels"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gateway_commands" ADD CONSTRAINT "gateway_commands_gateway_id_gateways_id_fk" FOREIGN KEY ("gateway_id") REFERENCES "public"."gateways"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "gateway_commands_gateway_status_idx" ON "gateway_commands" USING btree ("gateway_id","status","created_at");--> statement-breakpoint
-- Escrito a mano (E13, docs/03 §7.3): cola de comandos del gateway Baileys. Aislamiento por organización,
-- como el resto de tablas de negocio (docs/02 §11). El gateway la consume con la conexión de servicio.
GRANT SELECT, INSERT, UPDATE, DELETE ON gateway_commands TO app_user;
--> statement-breakpoint
ALTER TABLE gateway_commands ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE gateway_commands FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON gateway_commands FOR ALL
  USING (organization_id = app_current_org())
  WITH CHECK (organization_id = app_current_org());
