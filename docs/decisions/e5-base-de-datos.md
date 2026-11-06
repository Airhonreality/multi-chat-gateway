# E5: base de datos real (PGlite, RLS, contrato de repositorios)

Fecha de cierre: 2026-11-05. Alcance: `packages/db`, suite de contrato en `packages/core/test/`, cambios mínimos en `packages/mock/src/repos.ts`.

## 1. Migraciones

- `packages/db/drizzle/0000_init.sql`: esquema generado por drizzle-kit (33 tablas, índices, claves foráneas).
- `packages/db/drizzle/0001_rls_tenant_isolation.sql`: RLS, rol de aplicación y función `app_current_org()`. Escrita a mano y registrada con `drizzle-kit generate --custom`.
- Comandos: `pnpm --filter @agency/db db:generate`, `db:migrate`, `db:seed`. La base local va en `PGLITE_DATA_DIR` (por defecto `./.pglite`, ignorada por git).
- El paquete sigue en CommonJS (como `mock`). Los scripts envuelven su lógica en `main()` y no usan top-level await ni `import.meta`.

## 2. Mecanismo de RLS

Documenta la sección 11 de `docs/02-datos.md`:

1. `withTenant(db, orgId, fn)` abre una transacción, ejecuta `set_config('app.organization_id', orgId, true)` y `set local role app_user`.
2. La política de cada tabla con `organization_id` es `USING` y `WITH CHECK` con `organization_id = app_current_org()`. La función devuelve `NULL` sin contexto, así que sin contexto no hay filas.
3. Todas las tablas con RLS usan `FORCE ROW LEVEL SECURITY`.
4. `app_user` es `NOSUPERUSER NOBYPASSRLS`. La prueba `migrations.test.ts` lo comprueba.
5. Tablas sin `organization_id` propio (`channel_health_events`, `message_receipts`, `contact_tags`) usan una política `EXISTS` sobre la tabla padre, que ya tiene RLS.
6. `installation` y `app_settings` son globales a la instancia y no tienen RLS.
7. Una prueba de guardia consulta `pg_class` y falla si una tabla con `organization_id` no tiene RLS forzado. Una tabla nueva sin política rompe la suite.

**Conexión de servicio.** PGlite es de un solo usuario y es superusuario, así que la conexión que usan migraciones, seed y procesos de sistema se salta RLS. Los repositorios que reciben `organizationId` ejecutan sus consultas dentro de `withTenant`. Los métodos de sistema sin organización (`claimPending` del relay, `markProcessed`, `findUnprocessed`, `finish`, `updateStatus` de borradores, `findByChannelIdentity`) usan la conexión de servicio. En E12 deben ir por un rol de servicio separado y auditado.

**Pendiente para E12.** Neon debe conceder permisos a `app_user` sobre las tablas futuras (`ALTER DEFAULT PRIVILEGES`), y cualquier migración nueva con tablas de negocio debe añadir su política. La prueba de guardia detecta el olvido.

## 3. Suite de contrato de repositorios

- **Ubicación:** `packages/core/test/repository-contract.ts`, exportada como `@agency/core/test/repository-contract`. Core define los puertos y no depende de `mock` ni de `db`. Las dos implementaciones dependen de core, así que la suite vive ahí. Sigue el precedente de `packages/contracts/test/channel-contract.ts`.
- **Uso:** `repositoryContract(nombre, makeHarness)`. El harness aporta los repositorios, `prepare(world)` (crea organizaciones y canales que exigen las claves foráneas) y `seedStages` (las etapas no están en el puerto).
- **Ejecuciones:** `packages/mock/test/repository-contract.test.ts` y `packages/db/test/repository-contract.test.ts`, que en E5 live usa el contenedor live (PGlite con RLS), no los repositorios sueltos.
- **Cobertura:** conversaciones (CAS), mensajes, outbox (reclamo, límite de lote, deduplicación, reintento, estados terminales), eventos de entrada (idempotencia), contactos, IA, catálogo (escapado de `%` y `_`), proyectos, etapas y secretos. Incluye aislamiento entre organizaciones en cada repositorio.

**Precisiones del contrato.** Son decisiones tomadas al implementar, no cambios de los docs:

- `OutboxRepository.insert` es idempotente por `(kind, dedupeKey)`: devuelve el id existente sin crear otra fila.
- `MessageRepository.save` es idempotente por `(conversationId, clientRef)` y no altera la fila existente (`do nothing`, como indica doc 03).
- `MessageRepository.findByConversation` devuelve los mensajes ordenados por `seq`.
- `CatalogRepository.search` trata `%` y `_` como texto literal.

**Correcciones a la implementación.**

- Repositorios Drizzle (corregidos):
  - El reclamo del outbox ignoraba `limit` y reclamaba todas las filas pendientes. Ahora usa `FOR UPDATE SKIP LOCKED` con límite.
  - `insertIdempotent` hacía comprobar-y-luego-insertar, con ventana de carrera. Ahora es un único `ON CONFLICT DO NOTHING`.
  - `messages.save` hacía `upsert` y ahora es `do nothing`.
  - El `upsert` de catálogo apuntaba a `(data_source_id, external_id)`, que es nulo en los fixtures y no conflictúa. Ahora apunta a `id`.
  - `secrets` tenía unicidad sobre `(org, name)` sin excluir revocados. Ahora es un índice parcial `where revoked_at is null`, como pide doc 02 §12.
  - La conexión era global con `file://./.pglite`. Ahora se inyecta (`openDatabase(dataDir?)`).
- Mock (`packages/mock/src/repos.ts`, cambio mínimo):
  - `MemoryMessageRepository.save` duplicaba mensajes con el mismo `clientRef`.
  - `MemoryMessageRepository.findByConversation` no ordenaba por `seq`.
  - `MemoryOutboxRepository.insert` no era idempotente.

## 4. Concurrencia, idempotencia y transacciones

`packages/db/src/transactions.ts`:

- `dispatchMessage`: una transacción con el paso CAS sobre `conversations` (`version`, `last_seq`, `automode`), el insert del mensaje y el insert en outbox. Si la IA llega tarde, guarda un borrador `automode_changed` en vez de enviar. Un envío humano pasa `AI_ON` a `HUMAN` en la misma transacción.
- `ingestInboundText`: `inbound_events` con `ON CONFLICT DO NOTHING`. Un mismo evento o un mismo `providerMessageId` nunca crea un segundo mensaje ni consume secuencia.

**Limitación de PGlite.** Su única conexión serializa las transacciones (el mutex de PGlite). Las pruebas (`dispatch-cas.test.ts`, `ingest-idempotency.test.ts`) llaman a las operaciones con `Promise.all` y comprueban que el resultado es exactamente uno. Eso valida la regla CAS y el orden, pero no la contención real de bloqueos entre conexiones. Esa parte debe validarse contra un Postgres de servidor antes de E12.

## 5. Seed

- `packages/db/src/seed.ts` (`seedFixtures`, sin efectos al importar; antes en `scripts/`, movido en E5 live) y `packages/db/scripts/run-seed.ts` (CLI).
- Carga 2 organizaciones, 2 canales, 4 etapas, 3 proyectos, 25 contactos y 100 productos. Es idempotente (`ON CONFLICT DO NOTHING`).
- Importa los fixtures de `@agency/mock`. La dependencia se declara en `packages/db/package.json` (en E5 live, ver §8).
- `toUuid` convierte los ids de fixture que no son UUID con un hash determinista, para que las referencias de etapa de los contactos sigan coincidiendo.

## 6. Desviaciones de doc 02

- Identificadores generados con `gen_random_uuid()` (v4) en vez de UUID v7, como ya estaba en el esquema de E5. Ordenables por tiempo en E6 si hace falta.
- `contacts`: índice único parcial `(organization_id, phone_e164) where phone_e164 is not null`, añadido.
- `secrets`: índice único parcial sobre `(organization_id, name) where revoked_at is null`, añadido.
- `channel_health_events`, `message_receipts` y `contact_tags` no tienen `organization_id`. RLS sigue a la tabla padre (ver §2).

## 7. Verificación

- `pnpm --filter @agency/db test`: 7 ficheros, 63 pruebas. Incluye migraciones desde cero, RLS, la suite de contrato con PGlite, concurrencia de despacho, idempotencia de ingesta y seed.
- `pnpm --filter @agency/db typecheck` y `lint`: exit 0.
- `pnpm --filter @agency/mock test`: 120 pruebas, incluidas las 33 de contrato. `typecheck` y `lint` exit 0.
- `pnpm depcruise`: sin violaciones de capas.

## 8. Contenedor live (E5 live)

**Qué es.** `packages/db/src/live-container.ts` exporta `createLiveContainer(options)`, con la misma forma que `MockContainer` (implementa `ApplicationPorts` y expone canal, LLM, datos, realtime, jobs, secretos, reloj, ids, presupuesto de IA, deduplicación de `ai.run`, documentos y cotizaciones). Los repositorios son Drizzle sobre PGlite con RLS.

**Opciones.**
- `pglite`: ruta (base en disco) o conexión ya abierta. Sin valor, base en memoria. Aplica las migraciones al crearlo.
- `databaseUrl`: se rechaza con un error explícito. El driver de Neon llega en E12, así que no se simula.
- `secrets`: obligatorio. `DevSecretsPort` usa una clave fija de desarrollo si falta `ENCRYPTION_MASTER_KEY`, así que el contenedor no lo elige en silencio.
- `clock` (por defecto, reloj real), `ids`, `channel`, `llm`, `jobs`, `realtime`, `documents`, `dataSource`: opcionales. Por defecto son los simulados de `@agency/mock`.

**Inventario de puertos.**

| Puerto | En packages/db | Nota |
|---|---|---|
| ConversationRepository, MessageRepository, OutboxRepository, InboundEventRepository, ContactRepository, CatalogRepository, ProjectRepository, PipelineStageRepository, SecretRepository | Sí | Ya existían |
| MessageReceiptRepository | Sí (nuevo) | `messages` y traza en `message_receipts` |
| AiRunRepository (+ `listRunning`), AiDraftRepository + AiDraftReads | Sí | `findById` de borradores es nuevo |
| QuoteRepository | Sí (nuevo) | Tabla `quotes` existente; las líneas guardan importes como texto |
| AiBudgetPort | Sí (nuevo, 0004) | `ai_budget_usage` |
| AiRunDedupePort | Sí (nuevo, 0004) | `ai_run_claims` |
| CRM: CrmContactRepository, StageChangeRepository, NoteRepository, AuditRepository, SegmentRepository | Sí | Ya existían |
| ChannelPort, LLMPort, RealtimePort, JobPort, DocumentSearchPort, DataSourcePort, SecretsPort, Clock, IdGenerator | Adaptadores de `@agency/mock` | No son de base de datos; ver excepción abajo |

**Migración 0004 (`0004_live_presupuesto_dedupe.sql`).**
- `ai_budget_usage`: `(organization_id, day)` único, `spent_micro_usd`. Tiene RLS forzado y `GRANT` a `app_user`, escritos a mano en el mismo fichero.
- `ai_run_claims`: `event_key` clave primaria. Es tabla de sistema sin `organization_id` ni RLS, porque el puerto `claim(key)` no recibe organización. La clave es el id del evento, único en la instancia. Solo la usa la conexión de servicio.
- Recuento tras la migración: 5 migraciones y 40 tablas.

**Aislamiento.**
- `withTenant` rechaza una organización que no sea UUID antes de abrir la transacción. Una consulta de negocio sin contexto falla con error, no devuelve filas en silencio.
- Las operaciones con organización van en `withTenant` (`SET LOCAL role app_user` y `app.organization_id`), así que RLS aplica.
- Operaciones de sistema sin organización (conexión de servicio, como en §2): reclamo y cierre del outbox, reconciliación de eventos, `aiRuns.finish`, `aiRunDedupe` y el seed.
- Excepción: `aiDrafts.updateStatus` no recibe organización en la firma del puerto. Resuelve la organización del borrador con una lectura de sistema por id y escribe dentro de su contexto de tenant, así que RLS vuelve a comprobar el aislamiento en el UPDATE.
- `applyReceipt` escribe la traza en `message_receipts` solo si el UPDATE del mensaje afectó a una fila. Una llamada desde otra organización no lanza.

**Prueba de caso de uso compartida.** `packages/core/test/flow-contract.ts` (`flowContract`) recorre el flujo completo: sembrar, recibir un inbound (y su reenvío), emitir `ai.run.requested` y ejecutarlo (y su duplicado), aprobar un borrador con texto corregido, rechazar otro, enviar la respuesta del operador, aplicar `delivered`, `read` y un `delivered` tardío por `providerMessageId`, y comprobar la base, el orden por `seq` y el aislamiento entre organizaciones. Lo ejecutan `packages/mock/test/flow-contract.test.ts` y `packages/db/test/flow-live.test.ts` con el mismo guion. `packages/db/test/live-container.test.ts` añade RLS sin contexto, siembra idempotente, presupuesto, deduplicación, cotizaciones y persistencia en disco.

**Excepción de capas: `packages/db` depende de `@agency/mock`.** La regla de depcruise no lo prohíbe (solo prohíbe que mock o db importen de web). Sin embargo, código de producción de `db` importa adaptadores simulados. Es aceptable mientras el canal y el LLM sean simulados. Al conectar proveedores reales, esos adaptadores se sustituyen y la dependencia se retira. Revisión: E12.

**Cambios en mock (mínimos, solo exportaciones).** `container.ts` extrae `fixtureMessagesFor`, `fixtureMessageId` y `SEED_DRAFTS` para que el contenedor live siembre exactamente los mismos datos. `index.ts` exporta esas piezas y `SimulatedAiBudget`, `SimulatedDocumentSearch`. El comportamiento del mock no cambia.

**Límites conocidos.**
- **Atomicidad.** Los casos de uso de core escriben en varios pasos (reservar `seq`, insertar mensaje, insertar outbox). El camino atómico de `transactions.ts` (`dispatchInTx`, `ingestInboundText`) no lo usa el contenedor. Un fallo entre pasos puede dejar estado parcial, igual que en el mock. Antes de E12 hay que decidir si los casos de uso reciben una transacción.
- **Concurrencia.** PGlite tiene una sola conexión. La contención real entre conexiones sigue sin validarse (ver §4).
- **Documentos.** La búsqueda documental sigue simulada (`SimulatedDocumentSearch`); no hay fragmentos reales cargados.
- **Neon.** No verificado: no hay driver ni red en este entorno.

**Verificación (E5 live).** `pnpm --filter @agency/db test`: 120 pruebas (antes 108). `pnpm --filter @agency/mock test`: 207 (antes 203). `pnpm --filter @agency/core test`: 413. `typecheck`, `lint` y `depcruise` en verde.

