-- 0001: Row Level Security por organización (docs/02-datos.md, sección 11).
-- Mecanismo:
--   * La conexión de la aplicación fija `app.organization_id` con set_config(..., true)
--     al inicio de cada transacción (ver withTenant en packages/db/src/connection.ts).
--   * app_current_org() devuelve NULL si el parámetro no está fijado; con NULL ninguna
--     fila cumple la política, así que la ausencia de contexto no filtra datos.
--   * Las tablas usan FORCE ROW LEVEL SECURITY: la política también aplica al propietario.
--   * El rol app_user no es superusuario ni tiene BYPASSRLS. La conexión de servicio
--     (migraciones, seed, relay del outbox) sí puede saltarse RLS; no debe usarse para
--     atender peticiones de usuario.
-- Rol de aplicación. Sin LOGIN: se asume mediante SET ROLE dentro de withTenant.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    CREATE ROLE app_user NOLOGIN NOSUPERUSER NOBYPASSRLS;
  END IF;
END
$$;
--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO app_user;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO app_user;
--> statement-breakpoint
-- Organización actual de la transacción. STABLE: se evalúa una vez por sentencia.
CREATE OR REPLACE FUNCTION app_current_org() RETURNS uuid
LANGUAGE sql STABLE AS $$
  SELECT NULLIF(current_setting('app.organization_id', true), '')::uuid
$$;
--> statement-breakpoint
-- Tablas con columna organization_id: aislamiento por fila en lectura y escritura.
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'ai_drafts', 'ai_model_profiles', 'ai_runs', 'audit_log', 'catalog_items',
    'channels', 'contact_identities', 'contacts', 'conversations', 'data_source_syncs',
    'data_sources', 'document_chunks', 'gateways', 'inbound_events', 'memberships',
    'messages', 'notes', 'outbox', 'personas', 'pipeline_stages', 'projects',
    'prompt_versions', 'quotes', 'resource_grants', 'secrets', 'tags', 'validation_findings'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I FOR ALL '
      'USING (organization_id = app_current_org()) '
      'WITH CHECK (organization_id = app_current_org())', t);
  END LOOP;
END
$$;
--> statement-breakpoint
-- organizations: la fila de la propia organización.
ALTER TABLE organizations ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE organizations FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON organizations FOR ALL
  USING (id = app_current_org())
  WITH CHECK (id = app_current_org());
--> statement-breakpoint
-- Tablas sin organization_id propia: la política sigue a la tabla padre (que ya tiene RLS).
ALTER TABLE channel_health_events ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE channel_health_events FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON channel_health_events FOR ALL
  USING (EXISTS (SELECT 1 FROM channels c WHERE c.id = channel_health_events.channel_id))
  WITH CHECK (EXISTS (SELECT 1 FROM channels c WHERE c.id = channel_health_events.channel_id));
--> statement-breakpoint
ALTER TABLE message_receipts ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE message_receipts FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON message_receipts FOR ALL
  USING (EXISTS (SELECT 1 FROM messages m WHERE m.id = message_receipts.message_id))
  WITH CHECK (EXISTS (SELECT 1 FROM messages m WHERE m.id = message_receipts.message_id));
--> statement-breakpoint
ALTER TABLE contact_tags ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE contact_tags FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON contact_tags FOR ALL
  USING (EXISTS (SELECT 1 FROM contacts c WHERE c.id = contact_tags.contact_id))
  WITH CHECK (EXISTS (SELECT 1 FROM contacts c WHERE c.id = contact_tags.contact_id));
-- installation y app_settings son globales a la instancia: sin RLS, solo permisos de tabla.
