# 02 — Modelo de datos

Motor: PostgreSQL (Neon). Convenciones:

- Claves primarias `uuid` generadas por el aplicativo (UUID v7, ordenable por tiempo).
- Toda tabla de negocio tiene `organization_id uuid not null` y `created_at`, `updated_at` (`timestamptz`).
- Borrado lógico (`deleted_at`) solo donde haya obligación de conservar historial; mensajes y auditoría son inmutables.
- Dinero: `price_minor bigint` (unidades menores, p. ej. centavos) + `currency char(3)`. Nunca `float` ni `numeric` con redondeo implícito.
- Enumeraciones como tipos `text` con `CHECK` (más fácil de evolucionar que `enum` nativo) y validadas con Zod.
- Campos flexibles: `jsonb` validado por Zod en la capa de repositorio, nunca confiado a la base.

## 0. Instalación y configuración de instancia

Cada despliegue es una instancia de un cliente (doc 06). Estas tablas guardan su estado.

```
installation(                       -- singleton: una fila por instancia
  id int primary key check (id = 1),
  status text check (status in ('pending','owner_created','completed')),
  completed_at timestamptz null,
  schema_version int not null,
  created_at, updated_at
)

app_settings(                       -- configuración no sensible editable desde la UI
  key text primary key,             -- 'instance.name', 'instance.timezone', 'instance.locale', ...
  value jsonb not null,             -- validado por Zod según la clave
  updated_by_membership_id uuid null,
  updated_at
)
```

## 1. Organizaciones e identidad

Una instancia puede contener varias organizaciones (por ejemplo, varias marcas de una agencia). En el caso habitual hay una sola.

```
organizations(id, name, timezone, settings jsonb, created_at, updated_at)

users(id, email citext unique, name, created_at, updated_at)           -- gestionada por Better Auth
sessions / accounts / verifications                                    -- tablas de Better Auth

memberships(
  id, organization_id, user_id,
  role text check (role in ('owner','agent','viewer')),
  status text check (status in ('active','invited','disabled')),
  unique (organization_id, user_id)
)

resource_grants(                                  -- permisos finos por recurso
  id, organization_id, membership_id,
  resource_type text check (resource_type in ('channel','project','persona')),
  resource_id uuid,
  access text check (access in ('read','write','manage')),
  unique (membership_id, resource_type, resource_id)
)
```

## 2. Canales y credenciales

```
channels(
  id, organization_id,
  provider text check (provider in ('cloud-api','instagram-graph','baileys-gateway')),
  display_name,
  external_account_id text,         -- phone_number_id, IG business id, JID del gateway
  status text check (status in ('connecting','active','degraded','disconnected','disabled')),
  capabilities jsonb not null,      -- snapshot de ChannelCapabilities validado por Zod
  default_persona_id uuid null,
  created_at, updated_at,
  unique (organization_id, provider, external_account_id)
)

channel_health_events(             -- conexión, desconexión, QR requerido, bloqueo
  id, channel_id, kind text, detail jsonb, occurred_at
)
```

Los secretos de canales, fuentes, IA y gateways viven en la tabla común `secrets` (sección 12).

## 2b. Gateways

```
gateways(
  id uuid primary key,              -- GATEWAY_ID
  organization_id, channel_id,
  label text,                       -- 'PC oficina', 'VPS'
  secret_id uuid,                   -- referencia a secrets (gateway.shared_secret)
  last_heartbeat_at timestamptz null,
  status text check (status in ('never_connected','online','degraded','offline','disabled')),
  version text null,                -- versión del gateway reportada en el latido
  created_at, updated_at
)
```

`status` se recalcula con el latido: `online` con latido en los últimos 2 minutos; `degraded` si el canal reporta errores; `offline` después de 2 minutos sin latido.

## 3. Contactos y conversaciones

```
contacts(
  id, organization_id,
  display_name, phone_e164 text null, email citext null,
  tags text[] default '{}',
  stage_id uuid null,               -- etapa del pipeline comercial
  project_id uuid null,
  segment text check (segment in ('lead','in_progress','after_sale','supplier','other')),
  notes_pinned text null,
  created_at, updated_at,
  unique (organization_id, phone_e164) where phone_e164 is not null
)

contact_identities(                 -- un contacto puede tener varios identificadores por canal
  id, organization_id, contact_id,
  channel_id, external_id text,     -- teléfono/JID/IGSID
  first_seen_at, last_seen_at,
  unique (channel_id, external_id)  -- regla de unicidad global por canal
)

conversations(
  id, organization_id, channel_id, contact_id,
  identity_id,                      -- identidad usada en este hilo
  automode text check (automode in ('AI_ON','HUMAN')),
  automode_reason text null,        -- 'manual', 'escalation', 'policy_timeout', ...
  automode_changed_at timestamptz,
  version bigint not null default 0,   -- control de concurrencia optimista (CAS)
  last_seq bigint not null default 0,  -- último número de secuencia asignado
  last_message_at timestamptz,
  last_inbound_at timestamptz,         -- para ventana de 24 h
  assignee_membership_id uuid null,
  status text check (status in ('open','snoozed','closed')),
  unread_count int default 0,
  created_at, updated_at,
  unique (channel_id, identity_id)     -- un hilo por identidad en cada canal
)
```

**Por qué `version` y `last_seq` en `conversations`.** `version` es el token del CAS que impide que la IA envíe después de que un humano tomó el hilo. `last_seq` asigna números de secuencia monotónicos por conversación para que el realtime y la reconciliación sean deterministas (ver doc 03).

## 4. Mensajes y eventos de entrega

```
messages(
  id uuid primary key,              -- UUID v7 generado por el Core
  organization_id, conversation_id,
  seq bigint not null,              -- secuencia dentro de la conversación
  direction text check (direction in ('inbound','outbound')),
  author_type text check (author_type in ('contact','ai','human','system')),
  author_membership_id uuid null,
  ai_run_id uuid null,
  content_type text check (content_type in ('text','image','audio','video','document','location','interactive','template','reaction','unsupported')),
  body text null,
  content jsonb not null,           -- contenido normalizado validado por Zod
  status text check (status in ('received','queued','sending','sent','delivered','read','failed','unknown','canceled','draft')),
  provider_message_id text null,
  client_ref text not null,         -- clave de idempotencia de envío = id del mensaje
  error jsonb null,
  sent_at, delivered_at, read_at, created_at,
  unique (conversation_id, seq),
  unique (conversation_id, client_ref)
)

-- Idempotencia de ingesta: un evento externo se persiste una sola vez por canal
inbound_events(
  id uuid primary key,
  organization_id, channel_id,
  provider_event_id text not null,  -- id de mensaje de Meta, id del gateway, o hash del payload
  payload_raw jsonb not null,       -- payload original para replay
  signature_verified boolean not null,
  received_at timestamptz not null,
  processed_at timestamptz null,
  attempts int default 0,
  last_error jsonb null,
  unique (channel_id, provider_event_id)
)

message_receipts(                   -- confirmaciones de entrega y lectura por proveedor
  id, message_id, status, provider_timestamp, raw jsonb, received_at,
  unique (message_id, status)
)
```

## 5. Outbox

```
outbox(
  id uuid primary key,
  organization_id,
  aggregate_type text, aggregate_id uuid,
  kind text check (kind in ('message.send','channel.typing','conversation.sync','ai.run.request')),
  payload jsonb not null,           -- validado por Zod según kind y versión
  dedupe_key text not null,         -- evita doble encolado lógico
  status text check (status in ('pending','claimed','done','retry','dead')),
  attempts int default 0,
  next_attempt_at timestamptz not null default now(),
  claimed_by text null, claimed_until timestamptz null,
  last_error jsonb null,
  created_at, updated_at,
  unique (kind, dedupe_key)
)
```

Índice parcial para el relay: `(status, next_attempt_at) where status in ('pending','retry')`.

## 6. Pipeline de IA y personalidades

```
personas(
  id, organization_id, name, description,
  active_prompt_version_id uuid,
  policy jsonb,                     -- modo de aprobación por tipo de acción, términos prohibidos, límites
  created_at, updated_at
)

prompt_versions(                    -- inmutable
  id, organization_id, persona_id, role text,   -- 'analyzer' | 'generator' | 'validator'
  version int, content text, content_hash text,  -- sha256 para trazabilidad
  created_by_membership_id, created_at,
  unique (persona_id, role, version)
)

ai_model_profiles(                  -- inmutable; cambios crean nueva versión
  id, organization_id, role text, version int,
  provider text, model text, params jsonb, timeout_ms int,
  created_at, unique (organization_id, role, version)
)

ai_runs(
  id uuid primary key,
  organization_id, conversation_id, triggering_message_id,
  stage text check (stage in ('context','analyzer','generator','validator','dispatch')),
  prompt_version_id, model_profile_id,
  input_hash text, input jsonb, output jsonb null,
  status text check (status in ('running','ok','error','timeout','canceled')),
  input_tokens int, output_tokens int, cost_micro_usd bigint,
  latency_ms int, error jsonb null,
  langfuse_trace_id text null,
  created_at, finished_at
)

ai_drafts(                          -- respuestas no enviadas que requieren aprobación o fueron retenidas
  id, organization_id, conversation_id, message_id null,
  ai_run_id, reason text,           -- 'approval_required' | 'validator_rejected' | 'automode_changed'
  body text, actions jsonb,
  status text check (status in ('pending','approved','rejected','superseded','sent')),
  decided_by_membership_id null, decided_at null,
  created_at
)

validation_findings(
  id, organization_id, ai_run_id,
  rule_code text, severity text check (severity in ('info','warn','block')),
  detail jsonb, created_at
)
```

`ai_runs.cost_micro_usd` se calcula con una tabla de precios versionada por modelo (`model_pricing`), para que los costos históricos no cambien cuando cambie un precio.

## 7. Fuentes de datos y catálogo

```
data_sources(
  id, organization_id,
  kind text check (kind in ('postgres_readonly','rest_api','google_sheets','csv_upload','document_upload','webhook_push')),
  name, status text check (status in ('draft','active','paused','error')),
  config jsonb not null,            -- sin secretos; validado por Zod según kind
  secret_id uuid null,              -- referencia a secrets (cifrado), p. ej. source.postgres.url
  mapping jsonb null,               -- mapeo de campos a catalog_items (ver doc 04)
  sync_schedule text null,          -- expresión cron
  last_synced_at, next_sync_at,
  created_at, updated_at
)

data_source_syncs(
  id, organization_id, data_source_id,
  started_at, finished_at,
  status text check (status in ('running','ok','partial','error')),
  cursor jsonb null,                -- cursor para reanudar
  records_upserted int, records_deleted int, errors jsonb null
)

catalog_items(
  id uuid primary key,
  organization_id, data_source_id,
  external_id text not null,        -- id en la fuente
  sku text null,
  name text not null,
  description text null,
  category text null,
  unit text null,                   -- 'm2', 'pieza', 'hora', ...
  price_minor bigint null,
  currency char(3) null,
  attributes jsonb not null default '{}',   -- atributos variables (acabado, medidas, color...)
  status text check (status in ('active','discontinued','draft')),
  source_updated_at timestamptz null,
  search_tsv tsvector generated always as (
    setweight(to_tsvector('simple', coalesce(sku,'')), 'A') ||
    setweight(to_tsvector('simple', coalesce(name,'')), 'A') ||
    setweight(to_tsvector('simple', coalesce(description,'')), 'B')
  ) stored,                         -- configuración 'simple' para no depender de idioma
  embedding vector(1024) null,      -- pgvector, opcional por ítem
  content_hash text not null,       -- detecta cambios en sincronizaciones
  updated_at,
  unique (data_source_id, external_id)
)

document_chunks(                    -- documentos no estructurados (PDF, guías, FAQ)
  id, organization_id, data_source_id, document_id, chunk_index,
  content text, embedding vector(1024),
  source_locator jsonb,             -- página, sección, URL
  content_hash text,
  unique (document_id, chunk_index)
)
```

Índices relevantes: GIN sobre `search_tsv`; HNSW sobre `embedding` (en `catalog_items` y `document_chunks`); índice en `(organization_id, sku)`; índice en `(organization_id, category)`.

## 8. Proyectos, pipeline comercial y notas

```
pipeline_stages(
  id, organization_id, name, position int, kind text check (kind in ('lead','quote','in_production','delivered','closed_won','closed_lost')),
  unique (organization_id, position)
)

projects(
  id, organization_id, name, kind text,        -- 'carpinteria', 'fundacion', ...
  status text check (status in ('planned','active','paused','done','cancelled')),
  metadata jsonb, created_at, updated_at
)

quotes(
  id, organization_id, contact_id, project_id null,
  status text check (status in ('draft','sent','accepted','rejected','expired')),
  currency char(3), subtotal_minor bigint, tax_minor bigint, total_minor bigint,
  lines jsonb not null,             -- líneas con referencia a catalog_item_id y precio congelado
  valid_until timestamptz, created_by_membership_id, created_at, updated_at
)

notes(                              -- notas internas; nunca entran al contexto de la IA
  id, organization_id, contact_id, conversation_id null,
  author_membership_id, body text, created_at
)

tags(id, organization_id, name, unique (organization_id, name))
contact_tags(contact_id, tag_id, primary key (contact_id, tag_id))
```

Las líneas de cotización congelan el precio al momento de emitir. Cambios posteriores en el catálogo no alteran cotizaciones emitidas.

## 9. Auditoría

```
audit_log(
  id uuid primary key,
  organization_id, actor_type text check (actor_type in ('user','system','ai','channel')),
  actor_id text,
  action text,                      -- 'conversation.automode.changed', 'message.sent', 'quote.sent', ...
  entity_type text, entity_id uuid,
  before jsonb null, after jsonb null,
  correlation_id text,
  occurred_at timestamptz not null default now()
)
```

Particionar por mes cuando supere ~10 millones de filas. Acceso de escritura solo por inserción desde la aplicación.

## 10. Reglas e invariantes (aplicadas en base de datos y en dominio)

| Invariante | Dónde se garantiza |
|---|---|
| Un hilo por identidad y canal | `unique (channel_id, identity_id)` |
| Número de secuencia único y sin huecos por conversación | `unique (conversation_id, seq)`; asignación en la misma transacción que el insert |
| Un mensaje no se duplica por reintento de envío | `unique (conversation_id, client_ref)` |
| Un evento externo se procesa una vez | `unique (channel_id, provider_event_id)` en `inbound_events` |
| La IA no envía si el automode cambió | CAS sobre `conversations.version` en la misma transacción que la inserción en outbox (doc 03) |
| Las cifras de una respuesta provienen de herramientas del turno | Validador determinístico (doc 04) |
| No hay escritura cruzada entre organizaciones | `organization_id` en todas las consultas + RLS |
| Cotizaciones emitidas son inmutables en precio | Líneas con precio congelado; cambios generan nueva cotización |

## 11. Row Level Security

Dentro de una instancia, RLS evita que un bug de la aplicación cruce datos entre organizaciones de la misma instalación. No es la frontera entre clientes, que es el despliegue.

Cada tabla de negocio activa RLS con política:

```sql
create policy tenant_isolation on messages
  using (organization_id = current_setting('app.organization_id')::uuid);
```

La conexión fija `app.organization_id` al inicio de cada transacción (`set_config(..., true)`). Los jobs de sistema que necesitan atravesar organizaciones (por ejemplo, el relay del outbox) usan un rol de servicio separado con políticas explícitas y auditoría; nunca el rol de aplicación.

## 12. Secretos cifrados

Tabla única para todos los secretos de nivel 1:

```
secrets(
  id uuid primary key,
  organization_id,
  name text not null,               -- nombre lógico: 'channel.cloud_api.access_token', 'ai.anthropic.api_key', ...
  owner_type text check (owner_type in ('channel','data_source','gateway','platform','ai_profile')),
  owner_id uuid null,
  ciphertext bytea not null,
  iv bytea not null,                -- 96 bits aleatorios
  auth_tag bytea not null,
  key_version int not null,         -- versión de la clave maestra
  fingerprint text not null,        -- últimos 4 caracteres o HMAC truncado, para la UI
  created_at, rotated_at null, revoked_at null,
  unique (organization_id, name) where revoked_at is null
)
```

Reglas:

- Algoritmo AES-256-GCM. IV aleatorio por registro.
- La clave maestra vive en variables de entorno (nivel 0), nunca en esta tabla.
- Un secreto revocado no se borra: se conserva la fila para auditoría, sin valor utilizable.
- `fingerprint` permite identificar el secreto en la UI sin revelarlo.

Otros datos cifrados:

- La sesión de WhatsApp del gateway se guarda en disco cifrada con `GATEWAY_ENCRYPTION_KEY`, que es una clave distinta de la maestra del Core.
- Datos personales (teléfono, email) van en texto plano para operar, con acceso restringido por RLS y por rol. El cifrado por columna queda como evolución si el cliente lo exige.

## 13. Retención

| Dato | Retención por defecto |
|---|---|
| `messages`, `ai_runs` | Indefinida, configurable por organización |
| `inbound_events.payload_raw` | 90 días, luego se conserva solo el hash y el resultado |
| `outbox` con estado `done` | 30 días |
| `audit_log` | Indefinida |
| Trazas de Langfuse | 90 días |
