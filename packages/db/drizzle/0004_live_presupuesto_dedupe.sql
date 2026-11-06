CREATE TABLE "ai_budget_usage" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"day" text NOT NULL,
	"spent_micro_usd" bigint DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ai_budget_usage_org_day_unique" UNIQUE("organization_id","day")
);
--> statement-breakpoint
CREATE TABLE "ai_run_claims" (
	"event_key" text PRIMARY KEY NOT NULL,
	"claimed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ai_budget_usage" ADD CONSTRAINT "ai_budget_usage_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
-- E5 live (escrito a mano): presupuesto de IA con aislamiento por organización (docs/02-datos.md, sección 11).
-- ai_run_claims no tiene organization_id ni datos de negocio: es tabla de sistema, sin RLS ni GRANT a app_user.
GRANT SELECT, INSERT, UPDATE, DELETE ON ai_budget_usage TO app_user;
--> statement-breakpoint
ALTER TABLE ai_budget_usage ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE ai_budget_usage FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON ai_budget_usage FOR ALL
  USING (organization_id = app_current_org())
  WITH CHECK (organization_id = app_current_org());
