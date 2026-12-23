# E5: base de datos real (PGlite, RLS, contrato de repositorios)

Fecha de cierre: 2026-11-05. Alcance: `packages/db`, suite de contrato en `packages/core/test/`, cambios mínimos en `packages/mock/src/repos.ts`.

## 1. Migraciones

- `packages/db/drizzle/0000_init.sql`: esquema generado por drizzle-kit (33 tablas, índices, claves foráneas).
- `packages/db/drizzle/0001_rls_tenant_isolation.sql`: RLS, rol de aplicación y función `app_current_org()`. Escrita a mano y registrada con `drizzle-kit generate --custom`.
- Comandos: `pnpm --filter @agency/db db:generate`, `db:migrate`, `db:seed`. Con `DATABASE_URL` apuntan a Postgres; sin ella, a PGlite en `PGLITE_DATA_DIR` (por defecto `./.pglite`, ignorada por git). Ver §9.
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

**Limitación de PGlite.** Su única conexión serializa las transacciones (el mutex de PGlite). Las pruebas PGlite (`dispatch-cas.test.ts`, `ingest-idempotency.test.ts`) validan la regla CAS y el orden, pero no la contención real de bloqueos entre conexiones. Esa parte se valida contra Postgres real en `concurrency.pg.test.ts` (§11).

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
- **Atomicidad.** Resuelta en §10: los casos de uso multi-paso se ejecutan en una unidad de trabajo (`UnitOfWork`). El camino de `transactions.ts` (`dispatchInTx`, `ingestInboundText`) se conserva para las pruebas de nivel de base.
- **Concurrencia.** Validada contra Postgres real en §11. PGlite sigue siendo de una sola conexión.
- **Documentos.** La búsqueda documental sigue simulada (`SimulatedDocumentSearch`); no hay fragmentos reales cargados.
- **Neon.** No verificado: no hay cuenta ni red desde este entorno. El código es el mismo driver (postgres.js) y solo cambia la URL; falta comprobar TLS, el pooler y los permisos de `app_user` en la base real (ver §9 y §12).

**Verificación (E5 live).** `pnpm --filter @agency/db test`: 120 pruebas (antes 108). `pnpm --filter @agency/mock test`: 207 (antes 203). `pnpm --filter @agency/core test`: 413. `typecheck`, `lint` y `depcruise` en verde.

## 9. Driver de Postgres (decisión)

- **Driver: `postgres` (postgres.js) 4.1.0**, fijado con `pnpm --filter @agency/db add -E`. Motivos: cliente puro JavaScript sin binarios nativos; `drizzle-orm/postgres-js` es el adaptador oficial de Drizzle; `prepare: false` evita sentencias preparadas, que el pooler de Neon en modo transacción no admite. `pg` (node-postgres) era la alternativa; se descartó por no aportar nada que se necesite aquí.
- **Selección:** `DB_DRIVER=pglite|postgres` fija el driver y es obligatorio fuera de pruebas. `DATABASE_URL` (`postgres://` o `postgresql://`) es solo la conexión del driver `postgres`: su presencia ya no elige la base, porque una URL en el `.env` cambiaba la base en silencio. En pruebas (`VITEST` o `NODE_ENV=test`) sin `DB_DRIVER` el valor es `pglite`. Fuera de pruebas, sin `DB_DRIVER`, `resolveDbDriver` (`src/connection.ts`) lanza un error que lo indica.
- **Neon después:** cambiar `DATABASE_URL` por la cadena de conexión de Neon. No hay cambios de código.
- **Tipos:** `DbClient` es la unión `PgliteDbClient | PostgresDbClient`. `pg` solo existe con PGlite (en Postgres es `null`). Los repositorios usan el tipo común `Db` (`PgDatabase`).
- **Contenedor local:** `docker-compose.yml` con `postgres:17`, puerto configurable (`POSTGRES_PORT`). `pnpm db:up` espera a que esté sano; `pnpm db:down` lo baja. Las credenciales de desarrollo están solo en el compose (valores por defecto) y en `.env.example` como placeholders. Ninguna contraseña real está en el repositorio.
- **Migraciones:** `db:migrate` aplica 0000 a 0004 contra la URL y no imprime credenciales. Verificado desde cero (volumen nuevo): 40 tablas, 5 migraciones registradas, `app_user` sin `BYPASSRLS` ni superusuario.

## 10. Unidad de trabajo y atomicidad

- **Puerto:** `UnitOfWork<R>` en `packages/core/src/ports.ts`, con `run(fn)`. `TxRepos` (en `application.ts`) reúne los repositorios que los casos de uso escriben dentro de la unidad. `UowPorts` es la dependencia `{ uow }`, y `ApplicationPorts` la incluye.
- **Mock:** `uow.run` es un no-op que pasa los mismos repositorios en memoria. No hay transacciones en mock, así que la atomicidad solo se prueba en db.
- **Db:** `LiveContainer.uow.run` abre `db.transaction` y crea los repositorios sobre esa transacción (`createRepositories(tx)`). `withTenant` reconoce una transacción abierta (`instanceof PgTransaction`) y la reutiliza: `SET LOCAL role app_user` y `app.organization_id` se fijan dentro de la misma transacción. Una operación de sistema (relay, reconciliación) no entra en la unidad.
- **Errores de negocio** (`use-cases/atomic.ts`): `inUnitOfWork` convierte un `BusinessAbort` en `err` y deshace lo escrito. Una excepción técnica se propaga tal cual. Los casos de uso no devuelven `err` a mitad de escritura.
- **Casos de uso envueltos:**
  - `ingestInbound`: evento, contacto, hilo, secuencia y mensaje. La emisión de `ai.run.requested` y `processed_at` van después del commit. Si la emisión falla, el barrido reintenta sin crear otro mensaje (igual que antes).
  - `dispatchMessage` (respuesta del operador y de la IA) y `retryMessage`: CAS de secuencia, mensaje y outbox.
  - `approveAiDraft`: mensaje, outbox y estado del borrador.
  - `applyDeliveryStatus`: transición, traza en `message_receipts` y bloqueo de la fila (`FOR UPDATE`) en la búsqueda por `providerMessageId`.
  - `createQuote`: solo escribe `quotes`. Se envolvió por coherencia con el resto; la atomicidad de una escritura única es trivial.
- **Fuera de la unidad (a propósito):** `relayOutbox` (cada elemento envía por el canal, que es externo y no transaccional), `rejectAiDraft` y `setAutomode` (una sola escritura condicional, que ya es atómica).
- **Concurrencia de la ingesta:** dos entregas de un contacto nuevo pueden crear el mismo hilo a la vez. La segunda choca con la clave única (`23505`) y su transacción se deshace; `ingestInbound` reintenta hasta tres veces (`isUniqueViolation`). El segundo intento encuentra el hilo ya creado. Lo detectó `concurrency.pg.test.ts`.

## 11. Pruebas de integración con Postgres real

- **Ficheros:** `*.pg.test.ts`. Se saltan sin `DATABASE_URL`. `pnpm --filter @agency/db test:pg` fija `PG_REQUIRED=1`, que convierte la ausencia de URL en error para que nunca pase en silencio.
- **Aislamiento:** cada fichero crea una base temporal en el mismo servidor (`agency_test_<aleatorio>`), la migra desde cero y la borra al final (`pg-helpers.ts`). La base de desarrollo no se toca.
- **(a) RLS** (`rls.pg.test.ts`, 6 pruebas): `app_user` sin `BYPASSRLS`; con contexto de A no ve filas de B; sin contexto no ve nada; no puede insertar en otra organización (`WITH CHECK`); el dueño de las tablas (sin superusuario) queda sujeto a RLS por `FORCE`; guardia en `pg_class`: toda tabla con `organization_id` tiene RLS forzado.
- **(b) CAS de despacho** (`concurrency.pg.test.ts`): cuatro envíos de IA concurrentes con la misma versión, uno gana (también a nivel de `transactions.ts`); tres operadores concurrentes sin versión confirman con secuencias 1, 2, 3.
- **(c) CAS de automode:** dos `setAutomode` concurrentes con la misma versión, uno gana; cuatro `setAutomodeIfVersion` concurrentes, uno se aplica.
- **(d) Idempotencia de ingesta:** cinco entregas concurrentes del mismo evento producen un único mensaje y `seq` 1; cuatro eventos distintos de un contacto nuevo producen una sola conversación con secuencias 1 a 4.
- **(e) Flujo live completo** (`flow-live.pg.test.ts`): el mismo guion `flowContract` que PGlite, sobre `createLiveContainer({ databaseUrl })`.
- **Atomicidad** (`atomicity.test.ts` con PGlite y `atomicity.pg.test.ts` con Postgres, mismo contrato en `atomicity-contract.ts`): en cada caso un repositorio ejecuta la operación real y después lanza. Se comprueba que no queda nada: respuesta del operador (mensaje, secuencia, outbox), aprobación de borrador (borrador en pendiente), ingesta (evento, contacto, hilo, mensaje), recibo de entrega (estado y traza) y cotización. Cada caso incluye un control sin fallo.
- **Comprobación de la prueba de atomicidad:** con la transacción desactivada (`uow.run` sin `db.transaction`), las cinco pruebas fallan. Se restauró el código.
- **Driver:** `connection.test.ts` cubre la selección de driver.

## 12. Verificación final (E5 real)

- `pnpm --filter @agency/db test` (PGlite): 15 ficheros, 129 pruebas; 4 ficheros pg saltados sin `DATABASE_URL`.
- `DATABASE_URL=… pnpm --filter @agency/db test:pg` (Postgres 17 de docker-compose): 4 ficheros, 19 pruebas.
- `pnpm --filter @agency/core test`: 413. `pnpm --filter @agency/mock test`: 207. `pnpm --filter @agency/contracts test`: 9.
- `pnpm lint` y `pnpm depcruise`: en verde.
- `pnpm typecheck`: en verde en contracts, core, mock, db y el resto de paquetes. **Falla en `apps/web` en dos líneas que dependen de este cambio de API, fuera del alcance de este trabajo:**
  - `apps/web/src/lib/webhooks/whatsapp.ts:92`: `applyDeliveryStatus` ahora recibe la unidad de trabajo. Debe pasar `{ uow: container.uow }` en lugar de `{ receipts: container.messages }`.
  - `apps/web/tests/e2e/auth-better-auth.spec.ts:129`: `f.db.pg` puede ser `null` (la conexión Postgres no tiene instancia PGlite). El fixture debe tipar la conexión PGlite o acceder a través de un guard.
- **No verificado:** Neon real (ver §8 y §9). Los permisos de `app_user` sobre tablas futuras siguen pendientes de `ALTER DEFAULT PRIVILEGES` en la base real (§2).


## 13. Listados de bandeja, recibos pendientes y migraciones bundle-safe (E6 §12)

Cierra los tres bloqueos de la bandeja live registrados en `docs/decisions/e6-jobs-realtime.md`, §12.

**Listados paginados (puertos en `packages/core/src/application.ts`).**
- `ConversationRepository.listByOrganization(organizationId, page?)`: orden `coalesce(last_message_at, created_at)` desc y luego `id` desc. Sin `page` devuelve todas (compatibilidad con los llamadores actuales).
- `AiDraftReads.listByConversation(conversationId, organizationId, page?)`: orden `created_at` desc y luego `id` desc. `ApplicationPorts.aiDrafts` pasa a tipo `AiDraftRepository & AiDraftReads`.
- Paginación por cursor keyset (`packages/core/src/pagination.ts`): `PageRequest { limit, after }` con `after = { sortAt, id }`, que es el último elemento de la página anterior (`cursorOf`). `limit` entero entre 1 y 500. La base compara la clave con `date_trunc('milliseconds', …)`, igual que la comparación en memoria, para que el cursor leído en JS coincida con la fila.
- `createdAt` de conversaciones: el repositorio Drizzle ahora lo persiste al crear (antes lo ignoraba y usaba `now()`). El orden de la bandeja depende de esa hora.
- Contrato compartido (`repository-contract.ts`): recorrido completo por páginas sin repetir ni saltar, límites inválidos, aislamiento por organización y por conversación.

**Recibos pendientes (puerto y migración 0005).**
- Problema: el proveedor puede notificar `delivered` mientras el relay aún tiene el mensaje en `sending` sin wamid. Antes el recibo se perdía (`unknown_message`).
- `MessageReceiptRepository` gana `lockProviderMessageId`, `recordPending` y `takePending`. La tabla `pending_receipts` (migración `0005_recibos_pendientes`) tiene RLS, `FORCE ROW LEVEL SECURITY`, política `tenant_isolation` y `GRANT` a `app_user`. Es única por `(organization_id, provider_message_id, status)`, así que un reenvío no duplica.
- El webhook (`applyDeliveryStatus`) toma el bloqueo del wamid. Si no hay mensaje, guarda el recibo y responde `outcome: "pending"`. Si hay mensaje, aplica los pendientes y el suyo en orden de `occurredAt` (y, a igual hora, por avance del estado), cada uno por la máquina de estados (`nextDeliveryStatus`).
- El relay, al guardar el wamid y el estado `sent`, lo hace dentro de la unidad de trabajo con el mismo bloqueo y drena los pendientes (`drainPendingReceipts`). Así no hay ventana en la que el webhook y el relay se pierdan mutuamente: el que llega antes deja el recibo guardado, y el que llega después lo ve en la base.
- `unknown_message` queda en la unión de `outcome` por compatibilidad, pero ya no se produce.
- Límite conocido: un recibo de un wamid que nunca se guarda queda en `pending_receipts` sin caducidad. Hace falta una limpieza periódica (pendiente, no bloquea la bandeja).
- Pruebas: `packages/core/test/receipts-race.test.ts` (relay real con un canal que entrega el recibo durante `send`; seis casos: antes del wamid, orden inverso, failed tras delivered, repetido, otra organización, wamid huérfano); contrato de pendientes en mock y en live; `packages/db/test/receipts-race.test.ts` (PGlite) y `receipts-race.pg.test.ts` (Postgres real, más una prueba concurrente de 12 mensajes con webhooks en paralelo con el relay).
- Contrato de repositorios sobre Postgres real: `packages/db/test/repository-contract.pg.test.ts`.
- Hallazgo en Postgres real: `findUnprocessed` pasaba un `Date` suelto en `sql\`\``, que postgres.js no serializa. Ahora se pasa como texto ISO con cast. PGlite no lo detectaba.

**Migraciones bundle-safe (`packages/db/src/migrate.ts`).**
- Se elimina `__dirname`. `migrateDatabase(client, { migrationsFolder })` acepta la carpeta por parámetro.
- Sin parámetro, `resolveMigrationsFolder()` busca en este orden: 1) `MIGRATIONS_DIR` (relativa al directorio de trabajo; si no tiene `meta/_journal.json`, error que nombra la variable); 2) la carpeta `drizzle` del paquete, localizada con `require.resolve("@agency/db")`; 3) búsqueda hacia arriba desde el directorio de trabajo (`packages/db/drizzle` o `drizzle`). Si nada encaja, error con las rutas probadas.
- Prueba: `packages/db/test/migrate-bundle.test.ts`. Migra desde cero en un proceso hijo cuyo directorio de trabajo es un temporal distinto del paquete (cargador `tsx/cjs`), con y sin `MIGRATIONS_DIR`.

**Verificación (E6 §12).**
- `pnpm --filter @agency/core test`: 420 pruebas. `@agency/mock test`: 216. `@agency/db test` (PGlite): 148, con 84 pruebas Postgres saltadas sin `DATABASE_URL`.
- `DATABASE_URL=… pnpm --filter @agency/db test:pg` (Postgres 17 de docker-compose): 6 ficheros, 84 pruebas en verde, tres ejecuciones seguidas de las pruebas de carrera y contrato sin fallos.
- `pnpm typecheck`, `pnpm lint` y `pnpm depcruise`: en verde (incluido `apps/web` con el estado actual del árbol).
- Recuento tras la migración: 6 migraciones y 41 tablas.
- Pendiente fuera de este paquete: `apps/web/src/lib/webhooks/whatsapp.ts` ya no recibe `unknown_message` (el recibo queda `pending`); conviene que el agente de web actualice ese caso. La bandeja puede pasar `{ limit, after }` a `listByOrganization` y `listByConversation` cuando se quiera paginar en la UI.
