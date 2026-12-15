# 04 — Motor de IA y fuentes de datos

## 1. Principio

El modelo **propone** texto y acciones; el sistema **dispone**. Todo lo que tenga consecuencias comerciales (precios, plazos, compromisos, cambios de etapa, envío) pasa por herramientas deterministas y validadores antes de tocar el canal.

## 2. Pipeline

Se ejecuta en la función Inngest `ai-pipeline`, disparada por `ai.run.requested`. Concurrencia: `conversationKey`, límite 1. Cada etapa es un `step` de Inngest y escribe una fila en `ai_runs`.

```
ai.run.requested
   │
   ├─ 1. context     → carga ventana de mensajes, contacto, proyecto, persona, fuentes activas
   ├─ 2. analyzer    → clasificación estructurada (modelo barato)
   ├─ 3. generator   → bucle con herramientas (modelo principal) → borrador estructurado
   ├─ 4. validator   → reglas deterministas + juez LLM → approve | rewrite | escalate
   ├─ 5. policy      → decide: auto_send | draft_only | approval_required
   └─ 6. dispatch    → CAS + outbox (doc 03) o ai_draft
```

### 2.1 Contexto

- Ventana de mensajes por presupuesto de tokens (no por cantidad fija): últimos N mensajes hasta un tope configurable por persona.
- Resumen acumulado del hilo, regenerado cuando la ventana se desplaza (`conversation_summaries`, versionado).
- Notas internas **nunca** entran al contexto. Las notas marcadas como `ai_visible` sí, explícitamente.
- Versión de conversación (`version`) registrada en `ai_runs.input`, necesaria para el CAS.

### 2.2 Analyzer

Salida (Zod):

```ts
export const AnalyzerOutput = z.object({
  intent: z.enum(['greeting','quote_request','project_status','complaint','after_sale','supplier','other']),
  sentiment: z.enum(['positive','neutral','negative','hostile']),
  urgency: z.enum(['low','normal','high']),
  language: z.string().length(2),                  // ISO 639-1
  entities: z.object({
    productMentions: z.array(z.string()).max(10),
    quantities: z.array(z.object({ value: z.number(), unit: z.string().nullable() })).max(10),
    dates: z.array(z.iso.date()).max(5),
  }),
  requiresCatalog: z.boolean(),
  requiresHuman: z.boolean(),
  reasons: z.array(z.string()).max(5),
});
```

Si `requiresHuman` es `true` o `sentiment` es `hostile`, el pipeline escala sin generar respuesta.

### 2.3 Generator con herramientas

Herramientas (JSON Schema generado desde Zod). Todas reciben `organizationId` **del contexto del servidor**, nunca del modelo:

| Herramienta | Función | Notas |
|---|---|---|
| `catalog_search` | Búsqueda full-text + filtros + vector sobre `catalog_items` | Devuelve ids, nombres, precios en minor units |
| `catalog_get` | Detalle de un ítem por id | — |
| `quote_preview` | Calcula total con reglas de precios | **Determinista**, sin LLM; no crea cotización |
| `docs_search` | Búsqueda semántica en `document_chunks` | Devuelve fragmentos con `source_locator` |
| `project_status` | Estado del proyecto del contacto | Solo lectura |
| `draft_reply` | Entrega el borrador final | Terminal; obligatorio para cerrar el bucle |

Límites: máximo 6 pasos de herramientas por turno; timeout total configurable; cada llamada se registra con entrada, salida y latencia.

Salida final (Zod):

```ts
export const GeneratorOutput = z.object({
  replyText: z.string().min(1).max(4096),
  citations: z.array(z.object({ kind: z.enum(['catalog','document']), refId: z.string() })).max(10),
  actions: z.array(z.discriminatedUnion('type', [
    z.object({ type: z.literal('set_stage'), stageId: z.uuid() }),
    z.object({ type: z.literal('request_quote'), items: z.array(z.object({ catalogItemId: z.uuid(), quantity: z.number().positive() })) }),
    z.object({ type: z.literal('create_note'), body: z.string().max(1000) }),
    z.object({ type: z.literal('handoff'), reason: z.string() }),
  ])).max(3),
  confidence: z.number().min(0).max(1),
});
```

Las acciones son **propuestas**. La política (paso 5) decide si se ejecutan. `request_quote` nunca crea precio: crea una cotización en `draft` con precios congelados por `quote_preview`.

### 2.4 Validador

Dos capas, en orden:

**Capa determinista (obligatoria, sin LLM):**

| Regla | Código | Severidad |
|---|---|---|
| Toda cifra monetaria en `replyText` coincide con un valor devuelto por `quote_preview` o `catalog_get` del mismo turno | `GROUNDING_AMOUNT` | block |
| Toda cifra con unidad (m², piezas, días) coincide con un resultado de herramienta | `GROUNDING_QUANTITY` | block |
| Ningún identificador de producto mencionado existe en el catálogo activo de la organización | `GROUNDING_PRODUCT` | block |
| Toda afirmación de disponibilidad, existencia, stock, plazo o precio (léxico versionado en `ai/lexico-disponibilidad.ts`) comparte al menos un término de identificación con un resultado de herramienta del turno; preguntas y negaciones no cuentan | `UNSUPPORTED_AVAILABILITY` | block (reescritura única, luego escala) |
| Términos prohibidos de la persona (lista versionada) | `POLICY_TERM` | block |
| No se incluyen datos de otros contactos, teléfonos, direcciones internas ni notas | `PII_LEAK` | block |
| Longitud dentro de `maxTextLength` del canal | `CHANNEL_LENGTH` | rewrite |
| Plazo prometido sin fuente de plazo en herramientas | `UNSOURCED_COMMITMENT` | block |
| Respuesta fuera del idioma del contacto | `LANGUAGE_MISMATCH` | warn |

La comparación de cifras normaliza separadores decimales y moneda; se compara en unidades menores.

**Capa juez (LLM barato, salida Zod):**

```ts
export const JudgeOutput = z.object({
  tone: z.enum(['ok','too_casual','too_formal','pushy','dismissive']),
  overpromise: z.boolean(),
  mentionsUnverifiedFact: z.boolean(),
  verdict: z.enum(['approve','rewrite','escalate']),
  feedback: z.string().max(500),
});
```

El juez no puede aprobar lo que la capa determinista bloquea. Si hay bloqueo determinista, no se llama al juez.

**Resultado del validador:**

- `approve`: continúa a política.
- `rewrite`: una sola reescritura del generador con `feedback` y los findings; si vuelve a fallar, `escalate`.
- `escalate`: no se envía; se crea `ai_draft` con `reason = validator_rejected` y el automode pasa a `HUMAN` con `automode_reason = 'escalation'`.

Cada hallazgo se persiste en `validation_findings`.

### 2.5 Política de aprobación

Configurable por persona, por tipo de acción y por canal (`personas.policy`):

| Modo | Comportamiento |
|---|---|
| `auto_send` | Envía tras validación |
| `draft_only` | Crea `ai_draft` pendiente; el humano aprueba cada respuesta |
| `approval_required` | Solo para acciones concretas (p. ej. `request_quote`, `set_stage` a `closed_won`); el texto se envía automáticamente |

Valores por defecto recomendados: `request_quote` y cualquier cifra en cotización siempre `approval_required`. Cambios de etapa a estados terminales siempre `approval_required`.

### 2.6 Dispatch

Mismo caso de uso que cualquier envío (doc 03, sección 4): CAS sobre `version` y outbox. La IA no tiene otro camino al canal.

## 3. Seguridad frente a entradas adversas

Los mensajes de clientes son texto no confiable.

- El contenido del cliente se envuelve en bloques delimitados y etiquetados como datos. Nunca se concatena en el mensaje de sistema.
- Las herramientas no aceptan identificadores de organización ni de contacto del modelo; se inyectan desde el contexto del servidor.
- Ninguna herramienta puede cambiar el automode, enviar a un contacto distinto, ni leer tablas fuera de su alcance.
- Las acciones se validan con Zod y con la política; una acción fuera de la lista no se ejecuta.
- Las salidas del modelo se tratan como entrada no confiable antes de renderizarse en la UI (escapado estándar de React; sin HTML del modelo).
- Pruebas de regresión con un conjunto de mensajes adversarios (instrucciones ocultas, intentos de descuento, solicitud de datos internos) en la suite de evals.

## 4. Configuración de modelos

Roles, no nombres de modelo, en el código:

| Rol | Función | Perfil inicial (configurable) |
|---|---|---|
| `analyzer` | Clasificación | `claude-haiku-5-5` |
| `generator` | Respuesta con herramientas | `claude-sonnet-5-5` |
| `judge` | Validación de tono y compromisos | `claude-haiku-5-5` |

Las claves de cada proveedor (`ai.<proveedor>.api_key`) son secretos de nivel 1: se cargan desde la UI durante el asistente de instalación o después, y el perfil referencia la clave por nombre, nunca por valor. Los perfiles viven en `ai_model_profiles` (inmutables, versionados). Un proveedor alternativo, como DeepSeek para el analyzer, se activa cambiando el perfil, sin tocar código. El SDK de Vercel AI SDK abstrae el proveedor.

Cada llamada registra `input_tokens`, `output_tokens` y `cost_micro_usd` según `model_pricing` versionado. Presupuesto por organización y por día, con alerta al 80% y corte suave al 100% (la IA pasa a `draft_only`).

## 5. Prompts y evaluación

- Prompts en `prompt_versions`, inmutables, con `content_hash`. Cada `ai_run` guarda el id de versión.
- Edición de prompts solo por roles `owner`; cada cambio genera una versión nueva y entrada en `audit_log`.
- Evals: conjunto de conversaciones doradas por persona (entrada, contexto, resultado esperado en intención, herramientas requeridas y findings del validador). Almacenado como dataset en Langfuse.
- CI: cambios en prompts, perfiles de modelo o reglas del validador ejecutan la suite; regresión en tasa de bloqueos, grounding o tono bloquea el merge.
- Revisión humana muestreada: un porcentaje configurable de respuestas `auto_send` se revisa y etiqueta; las etiquetas alimentan nuevos casos de eval.

## 6. Fuentes de datos

### 6.1 Concepto

Una organización conecta fuentes de datos (catálogo, precios, documentos, proyectos). Cada fuente se describe con un `kind`, una configuración validada, un mapeo a un modelo canónico y una política de sincronización.

### 6.2 Tipos de fuente

Decisión de alcance (2026-11-06): el único conector soportado es `rest_api`. Los demás tipos (`postgres_readonly`, `google_sheets`, `csv_upload`, `document_upload`, `webhook_push`) quedan fuera del plan. El producto es administración de mensajes e IA, no un ERP ni un CRM de fuentes externas.

| Kind | Modo | Descripción |
|---|---|---|
| `rest_api` | Pull programado o push | API con autenticación configurable (API key, OAuth2 client credentials, bearer); paginación por cursor o página |

### 6.3 SDK de conector

Interfaz que todo conector implementa (`packages/connectors`):

```ts
export interface DataConnector<C extends z.ZodType> {
  readonly kind: string;
  readonly configSchema: C;                        // Zod: valida configuración antes de guardar
  introspect(cfg: z.infer<C>, secrets: Secrets): Promise<Result<SourceSchema, ConnectorError>>;
  pull(cfg: z.infer<C>, secrets: Secrets, cursor: Cursor | null): AsyncIterable<SourceRecord | CursorMark>;
  healthcheck(cfg: z.infer<C>, secrets: Secrets): Promise<Result<true, ConnectorError>>;
}
```

`SourceRecord` es un registro crudo validado contra el esquema de la fuente. `CursorMark` permite reanudar tras un fallo. El conector no escribe en la base; devuelve registros al motor de sincronización.

### 6.4 Mapeo a modelo canónico

Flujo de activación de una fuente:

1. **Introspección:** el conector devuelve el esquema detectado (columnas, tipos, ejemplos).
2. **Mapeo:** el operador asigna campos a `catalog_items` (`external_id`, `sku`, `name`, `price`, `currency`, `unit`, `category`, `status`) y define cuáles van a `attributes`. Mapeo validado por Zod con reglas: `price` debe ser numérico no negativo; `currency` ISO 4217; `external_id` obligatorio y único.
3. **Vista previa:** se muestran N registros transformados y errores de validación por fila.
4. **Activación:** primera sincronización completa; luego sincronizaciones incrementales.

### 6.5 Motor de sincronización

Función Inngest `source-sync`, programada por `sync_schedule` o disparada manualmente.

- Lee con `pull` en lotes; transforma con el mapeo; valida cada fila con Zod.
- Filas válidas: upsert por `(data_source_id, external_id)`. Se compara `content_hash` para no escribir sin cambios.
- Filas inválidas: se registran en `data_source_syncs.errors` con número de fila; la sincronización termina en `partial`.
- Ítems ausentes en la fuente: marcados `discontinued` (no se borran), para no romper cotizaciones antiguas.
- Cursor persistido por lote; un fallo reanuda desde el último lote confirmado.
- Documentos: se extrae texto, se fragmenta (por encabezados con solapamiento), se calcula embedding y se guarda en `document_chunks` con `source_locator`.

### 6.6 Frescura y consumo por la IA

- Cada fuente expone `last_synced_at`. Si supera su umbral de frescura, el contexto de la IA incluye la advertencia `DATA_STALE` para el generador, y el validador bloquea cifras de esa fuente si el umbral se excede más del doble. Esta es una regla de seguridad del motor de IA, no un panel: no hay pantalla de frescura ni panel de fuentes (fuera de alcance).
- El generador nunca recibe registros completos del catálogo; recibe resultados de `catalog_search` acotados.

### 6.7 Búsqueda

- **Estructurada:** consultas Postgres sobre `catalog_items` con filtros tipados (categoría, rango de precio, unidad, atributos vía `jsonb`), búsqueda full-text (`search_tsv`) y, si hace falta, similitud vectorial.
- **Documental:** `document_chunks` con HNSW; se combina con búsqueda léxica para evitar que los nombres propios se pierdan en el vector.
- Los resultados incluyen identificadores estables que las citas y el validador usan.

### 6.8 Precios y cotizaciones

- `quote_preview` aplica reglas de precios por organización: precio base del catálogo, descuentos por volumen (tabla), impuestos, redondeo. Las reglas viven en la base, son versionadas y se evalúan en código determinista con tests.
- Una cotización emitida congela líneas y precio. Cambios de catálogo posteriores no la alteran.
- Enviar una cotización al cliente requiere aprobación humana por defecto y genera un documento o mensaje con el mismo contenido que la cotización guardada.

## 7. Realtime y estado de la IA en la UI

Eventos publicados durante el pipeline (`ai.step` en `conv:{id}`): `started`, `stage_done`, `rewriting`, `escalated`, `dispatched`, `failed`. La UI muestra el estado (por ejemplo, "analizando", "redactando", "validando") sin exponer prompts ni razonamiento interno. Los findings del validador aparecen en un panel colapsable para el operador.

## 8. Observabilidad del pipeline

- Una traza por `ai_run` en Langfuse, enlazada con `langfuse_trace_id`.
- Métricas: latencia por etapa, tasa de escalado, tasa de reescritura, bloqueos por regla, costo por conversación, tokens por rol.
- Alertas: aumento de escalados, error de proveedor, presupuesto al 80%, deriva de la tasa de bloqueos por grounding (síntoma típico de fuente desactualizada).
