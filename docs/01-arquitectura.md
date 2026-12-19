# 01 — Arquitectura

## 1. Vista general

```
                 ┌──────────────────────── Canales externos ────────────────────────┐
                 │ WhatsApp Cloud API │ Instagram Graph │ Baileys Gateway (Node)     │
                 └───────┬────────────┴────────┬────────┴──────────┬─────────────────┘
                         │ webhooks            │ webhooks          │ HMAC HTTP (ambos sentidos)
                         ▼                     ▼                   ▼
┌───────────────────────────── apps/web (Next.js, Vercel) ─────────────────────────────┐
│  Presentación: UI (shadcn/ui) · Route Handlers · Server Actions · Token realtime      │
│  ───────────────────────────────────────────────────────────────────────────────────  │
│  Ingress: verificación firma → parseo Zod → persistencia raw → 200 OK                 │
│  Aplicación: casos de uso (comandos y consultas) con transacciones                    │
│  Dominio: entidades, invariantes, máquinas de estado (puro TypeScript)                │
│  Puertos ↔ Adaptadores: canal, LLM, fuente de datos, realtime, jobs, secretos        │
└──────────┬──────────────────────┬───────────────────────────┬─────────────────────────┘
           │ SQL (Drizzle)        │ eventos                   │ publish
           ▼                      ▼                           ▼
   Neon Postgres + pgvector   Inngest (jobs durables)     Ably (realtime)
           ▲                      │
           └──── outbox relay ◄───┘  → ChannelPort.send → canal
```

Los jobs de larga duración (pipeline de IA, sincronización de fuentes, envíos) corren en Inngest, no en funciones de Vercel. Las funciones de Vercel solo reciben, validan y responden.

Cada cliente ejecuta **esta misma arquitectura en su propia cuenta** (ver doc 06). El gateway de WhatsApp no oficial corre en la máquina local o en un VPS del cliente y se comunica solo por conexiones salientes: eventos por HTTPS hacia el Core y comandos por Ably.

## 2. Capas

| Capa | Responsabilidad | Puede importar | No puede importar |
|---|---|---|---|
| **Dominio** (`packages/core/domain`) | Entidades, value objects, invariantes, máquinas de estado | Nada del proyecto; solo `zod` para tipos | Frameworks, DB, HTTP, SDKs |
| **Aplicación** (`packages/core/application`) | Casos de uso: comandos y consultas, orquestan dominio y puertos | Dominio, puertos | Adaptadores concretos |
| **Puertos** (`packages/core/ports`) | Interfaces TypeScript de cada dependencia externa | Contratos | Implementaciones |
| **Contratos** (`packages/contracts`) | Esquemas Zod versionados de todos los datos que cruzan fronteras | `zod` | Lógica |
| **Adaptadores de infraestructura** (`packages/infra-*`) | Implementan puertos: Drizzle, Inngest, Ably, canales, proveedores LLM, conectores | Puertos, contratos, SDKs | Dominio directamente (sí puede mapear a él) |
| **Presentación** (`apps/web`, `apps/gateway-baileys`) | HTTP, UI, composición (wiring) | Aplicación, contratos | Drizzle o SDKs de proveedor directamente |

Reglas aplicadas con `dependency-cruiser` en CI: cualquier import que viole la tabla rompe el build.

**Composición:** un único punto (`apps/web/lib/container.ts` y el equivalente en el gateway) construye los adaptadores y los inyecta en los casos de uso. Los tests de aplicación usan dobles de los puertos.

## 3. Puertos principales

```ts
// Todos los puertos devuelven Result<T, E> (neverthrow o tipos propios); no lanzan para errores de negocio.

interface ChannelPort {
  readonly id: ChannelProvider;                 // 'cloud-api' | 'instagram-graph' | 'baileys-gateway'
  readonly capabilities: ChannelCapabilities;   // ver abajo
  verifyInbound(req: RawRequest, secrets: ChannelSecrets): Result<true, SignatureError>;
  parseInbound(payload: unknown): Result<InboundEvent[], ParseError>;   // Zod
  send(msg: OutboundMessage, ctx: SendContext): Promise<Result<SendReceipt, SendError>>;
  sendTyping?(conversationRef: ExternalRef, on: boolean): Promise<void>;
  fetchStatus?(providerMessageId: string): Promise<Result<MessageStatus, SendError>>; // reconciliación
}

interface ChannelCapabilities {
  maxTextLength: number;
  supportsTemplates: boolean;
  customerWindowHours: number | null;     // ventana de 24h u otra; null = sin ventana
  supportsMedia: MediaKind[];
  supportsTyping: boolean;
  supportsReadReceipts: boolean;
  deliveryGuarantee: 'provider-ack' | 'webhook-status' | 'none';
  idempotentSend: boolean;                // ¿el proveedor deduplica por clave de cliente?
}

interface LLMPort {
  generateStructured<T>(args: { role: AiRole; schema: ZodType<T>; messages: Msg[]; tools?: ToolSet }): Promise<Result<StructuredOutput<T>, LLMError>>;
}

interface DataSourcePort {
  introspect(config: SourceConfig): Promise<Result<SourceSchema, SourceError>>;
  pull(config: SourceConfig, cursor: SyncCursor | null): AsyncIterable<SourceRecord>;
  healthcheck(config: SourceConfig): Promise<Result<true, SourceError>>;
}

interface RealtimePort { publish(channel: string, event: RealtimeEvent): Promise<void>; issueToken(principal: Principal): Promise<RealtimeToken>; }
interface JobPort       { emit(event: DomainEvent): Promise<void>; }        // idempotente por event.id
interface SecretsPort   { get(ref: SecretRef): Promise<string>; }
interface Clock         { now(): Date; }
interface IdGenerator   { next(): string; }                                 // UUID v7 (ordenable)
```

**Capacidades por canal, no por nombre.** El núcleo nunca pregunta "¿es WhatsApp?". Pregunta "¿tiene ventana de 24 h?", "¿deduplica envíos?", "¿confirma entrega por webhook?". Así WABA Cloud API, Instagram y Baileys se tratan con las mismas reglas, y un canal nuevo se añade implementando el puerto y declarando sus capacidades.

## 4. Estructura del monorepo

pnpm workspaces + Turborepo.

```
agency-core/
├─ apps/
│  ├─ web/                    # Next.js App Router: UI, route handlers, composición
│  └─ gateway-baileys/        # Servicio Node persistente (socket WhatsApp Web)
├─ scripts/
│  ├─ setup-keys.ts           # genera ENCRYPTION_MASTER_KEY, AUTH_SECRET, SETUP_TOKEN
│  └─ rotate-master-key.ts    # re-cifra la tabla secrets con una nueva key_version
├─ .env.example               # nombres y formato de variables, sin valores
├─ packages/
│  ├─ contracts/              # Zod: InboundEvent, OutboundMessage, RealtimeEvent, AI outputs, SourceConfig…
│  ├─ core/
│  │  ├─ domain/              # entidades, invariantes, máquinas de estado
│  │  ├─ application/         # casos de uso
│  │  └─ ports/               # interfaces
│  ├─ db/                     # Drizzle schema, migraciones, repositorios, RLS
│  ├─ secrets/                # SecretsPort, cifrado AES-256-GCM, rotación, redacción
│  ├─ channel-cloud-api/      # adaptador WABA Cloud API
│  ├─ channel-instagram/      # adaptador Instagram Graph
│  ├─ channel-baileys-client/ # cliente HTTP hacia el gateway (lado Core)
│  ├─ ai/                     # pipeline, prompts, proveedores (AI SDK), validadores
│  ├─ connectors/             # SDK de conector + conector rest_api (único en alcance, ver decisions/e13-alcance.md)
│  ├─ realtime-ably/          # adaptador RealtimePort
│  ├─ jobs-inngest/           # adaptador JobPort + funciones
│  ├─ observability/          # OpenTelemetry, pino, Sentry, Langfuse
│  ├─ ui/                     # shadcn/ui componentes propios y compuestos
│  └─ config/                 # tsconfig, eslint, dependency-cruiser, vitest base
└─ docs/
```

## 5. Stack por subsistema

| Subsistema | Elección | Motivo principal | Alternativa descartada |
|---|---|---|---|
| Framework web | **Next.js (App Router) + TypeScript estricto** | Estándar de facto con Vercel; RSC y route handlers | Remix / SvelteKit (menor ecosistema para este caso) |
| Validación y contratos | **Zod 4** | Esquema único → tipos, validación runtime, JSON Schema para LLM y conectores | io-ts, Valibot (menos ecosistema en tool-calling) |
| Base de datos | **Neon Postgres** | Serverless, branching para pruebas, pgvector, RLS | Supabase (acoplaría auth y realtime que ya cubrimos aparte) |
| Driver | **`@neondatabase/serverless`** (Pool sobre WebSocket para transacciones) | El driver HTTP no soporta transacciones interactivas, y el outbox las necesita | Driver HTTP solo |
| ORM y migraciones | **Drizzle ORM + drizzle-kit** | SQL tipado y explícito; CAS y `FOR UPDATE SKIP LOCKED` sin fricción | Prisma (abstracción que estorba en locks y consultas complejas) |
| Jobs durables | **Inngest** | Pasos reintentables, `sleep` para jitter, concurrencia por clave (`conversation_id`), deduplicación por ID de evento | QStash (sin pasos ni concurrencia por clave); Trigger.dev (válido, equivalente) |
| Realtime | **Ably** | Canales, presencia (quién está mirando/escribiendo), historial para reconexión, tokens con capacidades | Pusher (equivalente); SSE propio (requiere infraestructura persistente) |
| Autenticación | **Better Auth** + RBAC propio por organización | Datos de usuarios en nuestra base, sin costo por usuario | Clerk (excelente DX, pero usuarios fuera de nuestra base) |
| IA (SDK) | **Vercel AI SDK** con proveedores intercambiables | Salida estructurada con Zod, tool calling, streaming, múltiples proveedores | Llamadas HTTP directas |
| Modelos | Configurables por rol (ver doc 04) | Costo y latencia por etapa | Modelo único hardcodeado |
| Trazas LLM y evals | **Langfuse** | Trazas, versionado de prompts, datasets de evaluación | Helicone (más orientado a proxy) |
| Errores | **Sentry** | Estándar, integración con Next.js e Inngest | — |
| Logs | **pino** + OpenTelemetry | Logs estructurados con correlación por traza | winston |
| UI | **shadcn/ui + Tailwind CSS** | Primitivas accesibles (Radix) que copiamos y poseemos | Librerías cerradas de componentes |
| Estado servidor (cliente) | **TanStack Query** | Caché, reintentos, invalidación tras eventos realtime | SWR (menos control de mutaciones) |
| Listas largas | **TanStack Virtual** | Virtualización de conversaciones y mensajes | react-window |
| Buscador global (Cmd+K) | **shadcn Command (cmdk)** | Primitiva compuesta de comandos y atajos | Implementación propia |
| Formularios | **react-hook-form + `@hookform/resolvers/zod`** | Mismo esquema Zod en cliente y servidor | Formik |
| Cifrado de secretos | **AES-256-GCM** con clave maestra en el proveedor de hosting (o KMS) | Credenciales de canales y fuentes cifradas en reposo | Texto plano en variables |
| Pruebas unitarias e integración | **Vitest** + Testcontainers o rama de Neon | Rápido; prueba contra Postgres real | Jest |
| Pruebas E2E | **Playwright** | Estándar para flujos de bandeja | Cypress |
| Pruebas de carga | **k6** | Escenarios de ráfaga de webhooks | Artillery |
| CI/CD | **GitHub Actions** + Turborepo remote cache | Caché y ejecución selectiva | — |
| Lint y reglas de capas | **ESLint (typescript-eslint) + dependency-cruiser** | Reglas de arquitectura ejecutables | Solo convenciones |

## 6. Ubicación del cómputo

| Carga | Dónde corre | Motivo |
|---|---|---|
| UI y route handlers | Vercel | Edge y serverless para la interfaz |
| Ingesta de webhooks | Vercel (respuesta < 200 ms) | Solo validar, persistir raw y encolar |
| Pipeline de IA, envíos, sincronizaciones | Inngest (invocado desde Vercel, ejecuta pasos con sus propios tiempos) | Duración ilimitada por paso, reintentos |
| Gateway Baileys | **Servicio Node persistente en cualquier host que lo mantenga encendido**: PC del operador, VPS o dispositivo Android con Termux. Mismo código en todos los casos (ADR-017) | Socket persistente. El tipo de host no se restringe: el proyecto es experimental y se acepta el riesgo de suspensión en Android |
| Base de datos | Neon, de la cuenta del cliente | — |

## 7. Decisiones de arquitectura (ADR)

**ADR-001 · Monorepo con capas verificadas.** Un repositorio para que los contratos y el dominio se compartan sin publicar paquetes. Las capas se verifican en CI, no por convención.

**ADR-002 · Gateway de canal como servicio separado, sin puertos entrantes.** (El alta se resuelve por código de dispositivo, ADR-017.) Baileys requiere un proceso de larga duración con estado de sesión; no puede vivir en funciones serverless. Eventos entrantes: HTTPS saliente del gateway hacia el Core, firmados con HMAC. Comandos de envío: canal Ably por el que el gateway se suscribe. La red del cliente no expone ningún puerto, lo que hace viable correrlo en casa sin IP fija ni túnel.

**ADR-003 · Canales detrás de puertos con capacidades declaradas.** Cloud API, Instagram y Baileys son adaptadores. El núcleo decide por capacidades (ventana, idempotencia, confirmación de entrega). Esto permite operar cualquier número o cuenta sin cambios en el núcleo.

**ADR-004 · Outbox transaccional para toda escritura externa.** Garantiza que no haya efectos externos sin registro y que no haya registros sin intento de efecto.

**ADR-005 · Inngest para orquestación.** Un paso = una transacción o una llamada externa, reintentable de forma aislada. La concurrencia por `conversation_id` serializa el procesamiento por conversación sin bloqueos manuales.

**ADR-006 · Zod como única fuente de esquemas.** Los tipos TypeScript se infieren. Las salidas del LLM, los payloads de canal, las configuraciones de conector y los eventos de realtime se validan con el mismo esquema.

**ADR-007 · Realtime como notificación, la base como verdad.** Ably transporta eventos posteriores al commit con número de secuencia. El cliente detecta huecos y los rellena desde la API.

**ADR-008 · Postgres como única base operacional, incluida la búsqueda vectorial.** pgvector en Neon evita un segundo almacén hasta que haya evidencia de necesitarlo.

**ADR-009 · RLS como defensa en profundidad.** La capa de repositorio filtra por `organization_id`; Postgres RLS lo refuerza dentro de la instancia. La separación entre clientes ya no depende de esto, porque cada cliente tiene su propia base (ADR-013).

**ADR-010 · Secretos de nivel 1 cifrados en base; clave maestra en variables de entorno.** Credenciales de canales, tokens de fuentes y claves de IA se cifran con AES-256-GCM en la tabla `secrets`. La clave maestra vive en variables de Vercel (nivel 0) y nunca en la base. Detalle en doc 06.

**ADR-013 · Una instancia por cliente (despliegue propio).** El repositorio es open source. Cada cliente hace fork, despliega en su Vercel con su Neon, y su gateway corre en su máquina o VPS. Ventajas: sin base compartida, sin costo de operación central, aislamiento real de datos y claves. Costos: el instalador debe ser sólido (ADR-014) y las actualizaciones dependen de que cada cliente sincronice su fork.

**ADR-014 · Asistente de instalación y configuración de dos niveles.** El nivel 0 (arranque) es variables de entorno. El nivel 1 (operación) se gestiona desde la UI, cifrado en base. El asistente `/setup` se protege con `SETUP_TOKEN` y se bloquea de forma permanente al terminar. No se automatizan escrituras en Vercel desde la aplicación por defecto (concentran permisos).

**ADR-015 · Comandos del gateway por Ably, no por HTTP entrante.** Para que el gateway funcione en redes domésticas sin configuración. Respaldo por polling HTTP. Si Ably cae, los envíos quedan en el outbox y se reanudan.

**ADR-016 · WhatsApp Cloud API como canal principal; Baileys opcional.** La API oficial entrega los eventos a nuestro servidor con reintentos de Meta y no depende de una máquina del cliente. Baileys queda como adaptador opcional para casos concretos, con sus limitaciones de sincronía documentadas. El núcleo no cambia por esta decisión: es solo prioridad de implementación y de documentación.

**ADR-011 · Pipeline de IA con persistencia por paso.** Cada etapa escribe su entrada, salida, modelo, versión de prompt, tokens, costo y latencia en `ai_runs`. Permite auditoría, evals y reproducción.

**ADR-012 · Ningún dato numérico o monetario sale del LLM sin contraste.** Los importes se redondean a unidades menores enteras (`bigint`) con moneda ISO 4217. Toda cifra en una respuesta debe coincidir con un resultado de herramienta del mismo turno (ver doc 04).

## 8. Requisitos transversales

- **Configuración:** `env.ts` valida el nivel 0 con Zod al arrancar; falla rápido si falta algo. El nivel 1 se lee del módulo `secrets` bajo demanda y se valida con su esquema al cargarlo. Ver doc 06.
- **Errores:** errores de negocio como valores (`Result`); excepciones solo para fallos inesperados, que van a Sentry.
- **Trazabilidad:** cada request, job y evento lleva `correlation_id`, propagado a logs, trazas de OpenTelemetry y eventos de Ably.
- **Zona horaria:** todas las marcas de tiempo son `timestamptz` en UTC; la UI formatea con la zona de la organización.
- **Autorización:** RBAC por organización (`owner`, `agent`, `viewer`) y permisos por recurso (canal, proyecto). Se evalúa en el caso de uso, no en la UI.
