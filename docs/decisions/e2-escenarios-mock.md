# E2: escenarios del modo mock, casos de uso y ubicación de la suite de contrato

Estado: aceptada (cierre de E2). Texto de `envio-fallido` actualizado en E12 para reflejar el contrato de E6. Ámbito: `packages/core`, `packages/mock`, `packages/contracts/test`, `apps/web` (cableado del contenedor).

## 1. Activación de escenarios

- **Única fuente:** la variable `MOCK_SCENARIO`, leída solo en el punto de entrada de la aplicación (`apps/web/src/lib/runtime.ts`). `packages/mock` y `packages/core` no leen `process.env`.
- `MockContainer({ scenario })` recibe el escenario por parámetro. Sin valor es `"ninguno"` (camino feliz). La opción `env` se eliminó.
- `bootMock({ env, scenario })` (`packages/mock/src/boot.ts`) valida el nivel 0 con `loadEnv`, exige `DATA_MODE=mock`, resuelve el escenario y siembra los fixtures. Es lo que usa la aplicación y lo que prueba `packages/mock/test/arranque-flujo.test.ts`.
- Valores válidos: `MOCK_SCENARIOS` en `packages/mock/src/scenarios.ts`. Vacío, ausente o `"ninguno"` equivalen al camino feliz. Un valor desconocido lanza un error que lista los válidos.
- `packages/core/src/env.ts` no valida `MOCK_SCENARIO`; solo valida `DATA_MODE`, `NODE_ENV` y el resto del nivel 0.

## 2. Efecto de cada escenario

| Escenario | Efecto en el adaptador | Prueba |
|---|---|---|
| `ninguno` | Fixtures sin fallos inyectados | `arranque-flujo.test.ts` |
| `inbox-vacia` | `seedFixtures()` no siembra conversaciones | `escenarios.test.ts`, E2E |
| `cliente-enojado` | `SimulatedLLM` con guion hostil (requiere humano) | `escenarios.test.ts` |
| `envio-fallido` | cola determinista del canal: **permanente, permanente, luego ok** (contrato vigente desde E6; ver `e6-jobs-realtime.md` §9). Un transitorio no se inyecta en el escenario: el backoff no ocurre dentro de la petición del operador. | `escenarios.test.ts`, E2E |
| `envio-desconocido` | tasa de `unknown` = 1; `statusOf(clientRef)` devuelve `unknown` | `escenarios.test.ts`, E2E |
| `ventana-cerrada` | reloj +25 h; texto fuera de 24 h se rechaza (`WINDOW_CLOSED`) | `escenarios.test.ts`, E2E |
| `conflicto-automode` | conversación con versión 3 y ejecución de IA con `expectedVersion` 2 | `escenarios.test.ts`, E2E |
| `datos-desactualizados` | `SimulatedDataSource` con registros de hace 90 días | `escenarios.test.ts` |
| `llm-lento` | retardo de 2000 ms en `SimulatedLLM` | `escenarios.test.ts` |
| `llm-error` | `SimulatedLLM` devuelve `LLM_ERROR` | `escenarios.test.ts` |

Las salidas del LLM se validan con `safeParse` contra el esquema del llamador. Una salida inválida devuelve `LLM_SCHEMA`.

El envío `unknown` devuelve `ok: true` con `providerMessageId: null`, porque `ChannelPort` no tiene variante `unknown`. Se reconcilia por `clientRef`, no por id de proveedor.

## 3. Casos de uso (`packages/core/src/use-cases`)

Funciones puras que reciben puertos por parámetro y devuelven `Result` con `UseCaseError` (código + mensaje).

| Caso de uso | Qué garantiza | Errores principales |
|---|---|---|
| `ingestInbound` | Idempotente por (canal, id externo): un reenvío no crea otro mensaje. Crea contacto y conversación (modo HUMAN) si no existen. | `SCOPE_MISMATCH`, `SIGNATURE_INVALID` |
| `dispatchMessage` | Mensaje saliente en cola + entrada en el outbox. La IA solo envía en AI_ON con la versión vigente; si el operador escribió a mitad, se cancela (`VERSION_CONFLICT`). | `WINDOW_CLOSED`, `CONCURRENT_UPDATE`, `EMPTY_BODY`, `NOT_FOUND` |
| `relayOutbox` | Reclama elementos, envía por el canal y deja el mensaje en `sent`, `unknown` (sin id de proveedor) o `failed`. | — (los fallos quedan en el mensaje) |
| `retryMessage` | Solo reintenta `failed`. Crea un mensaje nuevo con el mismo texto. | `MESSAGE_NOT_RETRYABLE`, `WINDOW_CLOSED` |
| `setAutomode` | Activa o desactiva la IA. Si se pasa `expectedVersion` y no coincide, rechaza. Cada cambio avanza la versión. | `CONCURRENT_UPDATE`, `INVALID_TRANSITION` |
| `approveAiDraft` | Aprueba un borrador pendiente; con `editedBody` envía el texto corregido con autoría humana. | `DRAFT_NOT_PENDING`, `EMPTY_BODY` |
| `rejectAiDraft` | Rechaza un borrador pendiente sin enviar nada. | `DRAFT_NOT_PENDING` |
| `assignConversation` | Asigna o quita el operador. No cambia modo ni versión. | `NOT_FOUND` |
| `createQuote` | Borrador con líneas que copian el precio vigente del catálogo. Cambiar el catálogo después no altera la cotización. | `NO_CONTACT`, `CATALOG_ITEM_UNAVAILABLE`, `PRICE_UNAVAILABLE`, `CURRENCY_MISMATCH`, `INVALID_QUANTITY`, `EMPTY_QUOTE` |

Decisiones:

- **Reserva de seq con CAS.** Cada mensaje reserva su `seq` con `incrementSeqAndVersion`, que compara la versión. El operador sin versión explícita reintenta contra la versión actual; la IA no reintenta. Así un envío del operador no se pierde por una escritura concurrente.
- **Borradores.** `AiDraftRepository` no tiene lectura por id. Se añadió `AiDraftReads` aparte para no tocar los adaptadores de `packages/db`, que implementan el puerto original.
- **Cotizaciones.** `QuoteRepository` es nuevo y lo implementa solo el mock. Los totales van en unidades menores (`bigint`). El impuesto es 0 hasta el motor de reglas (F3).
- **Máquinas de estado.** Se añadieron `aiDraftCanTransition` (pending → approved | rejected | superseded; approved → sent) y `isCustomerWindowOpen` (24 h desde el último inbound; sin inbound, cerrada). `failed` sigue siendo terminal por la máquina de mensajes; por eso el reintento crea un mensaje nuevo.
- **Pruebas.** `packages/core/test` usa dobles locales (`fakes.ts`), porque core no puede importar mock. Cada caso de uso tiene un caso feliz y al menos un error. El test de carrera del envío del operador está en `messaging.test.ts`.

## 4. Suite de contrato: dónde vive

Decisión: la suite se queda en `packages/contracts/test/channel-contract.ts` y la importan los tests de `packages/mock`. Ninguna dependencia apunta a mock desde contracts.

- Motivo: la regla de capas de `.dependency-cruiser.cjs` prohíbe que contracts importe de `packages/*` distinto de sí mismo.
- `packages/mock/test/channel-contract.test.ts` ejecuta la suite contra el canal por defecto y contra los canales de `envio-fallido`, `envio-desconocido` y `ventana-cerrada`.
- Los resultados de `send` y `fetchStatus` usan `value`, igual que `ChannelPort`.

## 5. Fixtures

- 25 contactos (15 de carpintería, 10 de fundación) con UUID válidos.
- 3 proyectos y 4 etapas de pipeline.
- 6 conversaciones de carpintería, con un inbound y una respuesta cada una (seq 1 y 2).
- Un borrador pendiente en José Sánchez y otro en Raquel Fernández, para que cada prueba E2E use uno distinto.
- Catálogo: 100 productos con precio en céntimos (`CATALOG`); `fixtures.test.ts` lo verifica.

## 6. Cableado en la aplicación

- `apps/web/src/lib/runtime.ts` construye el contenedor una vez por proceso (`globalThis`), con `bootMock`.
- La bandeja (`apps/web/src/app/inbox/page.tsx`) lee la vista del contenedor (`apps/web/src/lib/inbox-view.ts`).
- Las acciones van por rutas en `apps/web/src/app/api/inbox/**`. Cada ruta valida el cuerpo con Zod, llama a un caso de uso y devuelve la vista. Tras responder, el relay del outbox se ejecuta en la misma petición (modo mock, síncrono).
- Estados solo de interfaz (`?ui=cargando|error|desconectado|volumen|ia-escribiendo`): no son datos y no cambian el contenedor.
- Los fixtures fijos de `apps/web/lib/mock-data.ts` se eliminaron (no tenían consumidores).
- Para arrancar en local: `apps/web/.env.local` con `DATA_MODE=mock`, `CHANNEL_MODE=simulated`, `APP_URL=http://localhost:3000` y, si se quiere, `MOCK_SCENARIO=<escenario>`.

## 7. Límites conocidos

- **Escenarios en E2E:** cada escenario de datos tiene su servidor (puertos 3000 a 3007). `MOCK_SCENARIO` se fija al arrancar, así que no se puede cambiar en caliente. Cada servidor usa su propio directorio `.next/e2e-<puerto>` (`next.config.js`).
- **Versión del cambio de modo (resuelto):** `setAutomode` usa `ConversationRepository.setAutomodeIfVersion`, un CAS `UPDATE ... WHERE version = $expected` (mock y db). Con versión fijada, un conflicto devuelve `CONCURRENT_UPDATE`; sin versión, relee y reintenta. Pruebas: contrato de repositorios (mock y db) y `automode.test.ts`, incluida la carrera de dos cambios con la misma versión.
- **Identidad del canal (resuelto):** `identityId` ya no es el id externo. `channelIdentityId(organizationId, externalId)` (`packages/core/src/identity.ts`) deriva un uuid v5 estable con `node:crypto`. Lo usan el caso de uso de ingesta, la ingesta de db y los fixtures del mock. La unicidad por canal la sigue dando la clave `(channel_id, identity_id)`. Pruebas: vector RFC 4122, estabilidad, y `identity.test.ts` en core y db (la base acepta el uuid y rechaza el id externo crudo).
- **Comprobar estado:** un envío `unknown` no tiene id de proveedor y el puerto no permite consultarlo por `clientRef`. El botón vuelve a leer la vista y el mensaje sigue `unknown`. El servidor rechaza reenviarlo (`MESSAGE_NOT_RETRYABLE`).
- **Reintento automático:** el relay no reintenta solo; `failed` es terminal y el reintento lo decide el operador.
- **Contrato de `envio-fallido` (E12):** el primer envío y el segundo fallan de forma permanente (mensaje `failed`, elemento del outbox `dead`); el operador reintenta con `POST /api/inbox/messages/:id/retry` y el tercer envío sale. Descripción en `SCENARIO_DESCRIPTIONS`, alineada con este texto. Los transitorios se prueban con `setFailRate` y el reloj controlable (`packages/core/test/jobs.test.ts`, `packages/mock/test/jobs.test.ts`).
- **Autenticación:** la demo usa una organización y un operador fijos (`DEMO_ORG_ID`, `DEMO_MEMBERSHIP_ID`).
- `tsconfig` de `packages/mock` solo incluye `src/`; los tests no se comprueban con `tsc`. Vitest sí los ejecuta. (Pendiente; `packages/channel-cloud-api` ya tiene `tsconfig.test.json`.)
