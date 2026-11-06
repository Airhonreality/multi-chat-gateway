CREATE TABLE "pending_receipts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"provider_message_id" text NOT NULL,
	"status" text NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"error_code" text,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pending_receipts_org_wamid_status_unique" UNIQUE("organization_id","provider_message_id","status")
);
--> statement-breakpoint
ALTER TABLE "pending_receipts" ADD CONSTRAINT "pending_receipts_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
-- E6 §12 (escrito a mano): recibos de entrega pendientes, con aislamiento por organización (docs/02-datos.md, sección 11).
-- Los recibos no contienen datos de contacto: solo id de proveedor, estado, hora y código de error.
GRANT SELECT, INSERT, UPDATE, DELETE ON pending_receipts TO app_user;
--> statement-breakpoint
ALTER TABLE pending_receipts ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE pending_receipts FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON pending_receipts FOR ALL
  USING (organization_id = app_current_org())
  WITH CHECK (organization_id = app_current_org());
