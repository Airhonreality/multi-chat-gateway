CREATE TABLE "gateway_device_codes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"code_hash" text NOT NULL,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"approved_at" timestamp with time zone,
	"approved_by_membership_id" uuid,
	"gateway_id" uuid,
	"channel_id" uuid,
	"consumed_at" timestamp with time zone,
	CONSTRAINT "gateway_device_codes_code_hash_unique" UNIQUE("code_hash"),
	CONSTRAINT "gateway_device_codes_expiry_check" CHECK ("gateway_device_codes"."expires_at" > "gateway_device_codes"."requested_at")
);
--> statement-breakpoint
ALTER TABLE "gateway_device_codes" ADD CONSTRAINT "gateway_device_codes_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gateway_device_codes" ADD CONSTRAINT "gateway_device_codes_gateway_id_gateways_id_fk" FOREIGN KEY ("gateway_id") REFERENCES "public"."gateways"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gateway_device_codes" ADD CONSTRAINT "gateway_device_codes_channel_id_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channels"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "gateway_device_codes_org_expires_idx" ON "gateway_device_codes" USING btree ("organization_id","expires_at");--> statement-breakpoint
-- Escrito a mano (ADR-017): códigos de dispositivo del gateway. Aislamiento por organización, como el resto
-- de tablas de negocio (docs/02 §11). El emparejamiento sin sesión usa la organización del propietario
-- mediante withTenant, igual que la cola de comandos.
GRANT SELECT, INSERT, UPDATE, DELETE ON gateway_device_codes TO app_user;
--> statement-breakpoint
ALTER TABLE gateway_device_codes ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE gateway_device_codes FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON gateway_device_codes FOR ALL
  USING (organization_id = app_current_org())
  WITH CHECK (organization_id = app_current_org());
