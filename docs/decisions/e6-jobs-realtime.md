# E6: jobs con reintentos y realtime con recuperación por seq

Estado: aceptada (cierre de E6 en modo local). Ámbito: `packages/core/src/jobs`, `packages/core/src/use-cases/messaging.ts` (relay e ingesta), `packages/mock` (realtime, jobs, repos y contenedor), `apps/web/src/lib/inngest`, `apps/web/src/lib/realtime-sse.ts`, `apps/web/src/app/api/realtime`, `apps/web/src/app/api/inngest`.

## 1. Desviaciones del plan (doc 07, E6)

| Plan | Lo implementado | Motivo |
|---|---|---|
| Ably en cuenta de desarrollo (canales `org:{id}:inbox`, `conv:{id}`, token restringido) | **Implementado con cliente simulado** (§13). Por defecto (`REALTIME_MODE=sse`) sigue el SSE propio en proceso, con buffer por canal, y `/api/realtime/token` devuelve el token simulado. Con `REALTIME_MODE=ably`, el adaptador de Ably y el token restringido. La validación con Ably real espera a la cuenta del titular. | Decisión del titular para este bloque (§9, punto c). |
| Servidor de desarrollo de Inngest (`inngest dev`) | El cliente y las 5 funciones están registradas en `/api/inngest` (GET responde en modo dev). **El CLI no se ejecutó**: el paquete `inngest-cli` no descarga su binario en este entorno. | Sin sudo ni red para el binario. Pendiente de verificar con el CLI real. |
| `source-sync` | Stub explícito: `sourceSyncJob` devuelve `NOT_IMPLEMENTED` y no sincroniza nada. Probado en `packages/mock/test/jobs.test.ts`. | Los conectores son E10. |
| `ai-pipeline` | **Cerrado en E9** (§10): `aiPipelineJob` ejecuta el pipeline de core con LLM simulado y es idempotente por id de evento. | — |
| Escenario `envio-fallido`: transitorio, luego permanente, luego correcto | Ahora: permanente, permanente, correcto (contrato en §9). | Con backoff, un transitorio no se reintenta dentro de la misma petición del operador (el relay de la ruta solo reclama elementos vencidos). Los transitorios se prueban con `setFailRate` y el reloj controlable en `packages/core/test/jobs.test.ts` y `packages/mock/test/jobs.test.ts`. |

## 2. Reintentos del relay

- `relayOutbox` (`messaging.ts`) usa `RetryPolicy` (`packages/core/src/jobs/backoff.ts`): 8 intentos, base 1 s, tope 10 min.
- Retardo: `min(tope, base * 2^(n-1))` con jitter "igual" en `[retardo/2, retardo]`. El azar se inyecta (`random`) y el instante sale del `Clock` inyectado (`nextAttemptAt = clock.now() + retardo`).
- Solo los errores con `retryable: true` reintentan. Un error permanente pasa de inmediato a `failed` (mensaje) y `dead` (outbox).
- Tras agotar los intentos: mensaje `failed` con el último error y outbox `dead`. Un `dead` no se vuelve a reclamar.
- Mientras espera el siguiente intento, el mensaje sigue en `sending`. Al reclamar se revalida: `queued`, o `sending` con intentos previos (reintento propio), se envía; cualquier otro estado cierra el elemento sin enviar.
- `MemoryOutboxRepository` compara `nextAttemptAt` con el reloj del contenedor (antes usaba el reloj real). Esto permite simular el backoff en mock.

## 3. Ingesta y reconciliación

- `ingestInbound` sigue siendo idempotente por (canal, id externo). Con `{ resumeUnprocessed: true }` reprocesa un evento crudo sin `processed_at` sin crear un segundo mensaje: si ya existe el mensaje (`clientRef = providerEventId`), solo marca el evento.
- `inbound-reconcile` (cron de 1 min) reprocesa esos eventos (`inboundReconcileJob`).
- Limitación: si el fallo ocurre entre el insert de la ingesta y su commit (en mock no hay transacción real), el reintento puede consumir un `seq` sin mensaje. La transacción real llega con el adaptador de base de datos (E5/E7).

## 4. Realtime SSE

- Ruta: `GET /api/realtime/stream?channel=conv:<uuid>&since=<seq>`. Si no hay `since`, se usa la cabecera `Last-Event-ID` (la envía EventSource al reconectar). Cada trama lleva `id: <seq>`.
- Reproducción: `InProcessRealtime.replaySince` devuelve los eventos del buffer con `seq > since` (buffer de 500 por canal). Si el buffer ya no alcanza, el stream envía `event: resync` y el cliente recarga la conversación.
- Sin huecos ni duplicados: el stream se suscribe en el mismo tick que el replay y descarta cualquier evento vivo con `seq <= último enviado`.
- Heartbeat `: keepalive` cada 15 s. Al cerrarse la conexión (`cancel`/`abort`) se quita el suscriptor y se detiene el intervalo. Corrige el stub de `e3-interfaz-mock.md`, cuya limpieza no llegaba a ejecutarse.
- Solo los eventos con `seq` se reproducen. Los demás (p. ej. `conversation.updated`) se entregan en vivo.
- Cliente: `apps/web/src/lib/use-conversation-stream.ts` abre EventSource sobre la conversación activa, ignora `seq` ya vistos y recarga la vista. Expone `data-realtime` en `<html>` (`open`, `reconnecting`, `closed`) para las pruebas.

## 5. Entrada simulada

- `POST /api/realtime/simulate-inbound` (solo modo mock): `{ conversationId, text, providerEventId? }`. Construye un `InboundEventV1` con el teléfono del contacto y lo entrega por el trabajo `inbound.received`, el mismo que usa Inngest. Devuelve `messageId`, `seq` y `processingMs`.
- Mismo `providerEventId` = mismo evento: la segunda entrega devuelve el mensaje ya creado y no crea otro.
- En modo mock no hay servidor de Inngest: `ensureMockJobs` registra los manejadores en el `InProcessJobPort`.
- Latencia: `packages/mock/test/jobs.test.ts` exige menos de 1 s entre la entrega y la publicación en realtime. El E2E de `realtime.spec.ts` exige menos de 1 s desde el POST hasta que el texto aparece en la bandeja (`next dev`, ruta ya compilada).

## 6. Funciones de Inngest

| Función | Disparo | Trabajo |
|---|---|---|
| `process-inbound` | `inbound.received`, concurrencia 1 por `conversationKey` | `processInboundJob` (ingesta + realtime tras el commit) |
| `outbox-relay` | cron cada 10 min y `outbox.kick` | `outboxRelayJob` (relay con reintentos) |
| `inbound-reconcile` | cron cada minuto | `inboundReconcileJob` |
| `source-sync` | `source.sync` | stub `NOT_IMPLEMENTED` |
| `ai-pipeline` | `ai.run.requested`, concurrencia 1 por `conversationId` | `aiPipelineJob` (pipeline de IA, §10) |

Cada función envuelve el trabajo compartido de `@agency/mock` en `step.run`. El cliente usa `isDev` ligado a `NODE_ENV` (en producción exige `INNGEST_SIGNING_KEY`).

## 7. Límites conocidos

- Ningún productor live emite `outbox.kick`. El webhook de WhatsApp (E7, §10) persiste de forma síncrona y no emite `inbound.received`. El disparo de `ai.run.requested` tras un mensaje entrante está cerrado (E7, §11).
- En mock, los reintentos avanzan con el reloj controlable. Sin avanzar el reloj, un transitorio deja el mensaje en `sending` hasta el siguiente intento. Ningún camino de la interfaz produce transitorios: solo los inyectan las pruebas.
- Un envío del operador no publica `message.created` en realtime; otra pestaña no lo ve hasta recargar.
- La lista de conversaciones solo se refresca por eventos de la conversación activa.
- `simulate-inbound` no tiene autenticación. Desde E12 responde 404 salvo `DATA_MODE=mock` y `NODE_ENV!=production` (§9).

## 8. Verificación

- `pnpm --filter @agency/core test`, `pnpm --filter @agency/mock test`: en verde.
- `pnpm --filter web test` (E2E, incluye `realtime.spec.ts`): 37 pruebas en verde.
- `pnpm typecheck`, `pnpm lint`, `pnpm depcruise`: ver el registro del commit de E6.
- Pendiente: ejecutar el CLI real de Inngest (`inngest dev`) y medir la latencia en un navegador real fuera de `next dev`.

## 9. Cierre de E12 (desviaciones y decisiones pendientes)

**(a) Entrada simulada cerrada fuera de mock.** `POST /api/realtime/simulate-inbound` responde `404` (`NOT_FOUND`) salvo que `DATA_MODE=mock` y `NODE_ENV` sea distinto de `production`. La comprobación es `simulateInboundEnabled` (`apps/web/src/app/api/realtime/simulate-inbound/gate.ts`) y se evalúa antes de tocar el runtime, así que en `live` la ruta no llega a `getRuntime`. Pruebas: `apps/web/tests/e2e/admin-simulate-gate.spec.ts` (matriz de casos). El `404` por HTTP con `live` o `production` no se ha levantado en un servidor: queda como prueba pendiente junto a la instalación real (ver `docs/decisions/e12-endurecimiento.md`).

**(b) Contrato de `envio-fallido`.** Vigente desde E6 y documentado aquí y en `e2-escenarios-mock.md`:

| Envío | Resultado del canal simulado | Estado del mensaje | Outbox |
|---|---|---|---|
| 1.º | permanente | `failed` | `dead` |
| 2.º (reintento del operador) | permanente | `failed` | `dead` |
| 3.º (reintento del operador) | correcto | `sent` | `done` |

No hay transitorio en el escenario, así que el reintento automático no se activa. El texto de `SCENARIO_DESCRIPTIONS` (`packages/mock/src/scenarios.ts`) se corrigió para coincidir. Sin cambio de comportamiento.

**(c) Ably: decidido (ver §13).** El titular eligió Ably (opción 1). Lo que sigue es el texto original de la decisión pendiente, que se conserva como registro: Realtime sigue en SSE propio (esta sección, §1). El titular ha decidido dejar la elección de Ably para el final de E12. Efectos mientras esté pendiente:

- `packages/core/src/env.ts` exige `ABLY_API_KEY`, `ABLY_PUBLIC_KEY` y `ABLY_SECRET` en `DATA_MODE=live`. Una instancia de producción no arranca sin ellas aunque no use Ably.
- `.env.production.example` las lista vacías por esa razón.
- doc 06, nivel 1, prevé `ably.api_key` en la tabla `secrets`. Se contradice con lo anterior.
- `/api/realtime/token` devuelve un token simulado. Con Ably real habría que implementar el endpoint de capacidades restringidas.
- El diseño de doc 03 (§6.4, "Por qué no SSE propio") descarta el SSE propio porque Vercel no mantiene conexiones persistentes de forma fiable. El bus de E6 (`InProcessRealtime`) guarda el buffer en memoria del proceso: en un despliegue serverless, cada instancia tendría su propio buffer y los eventos no llegarían entre instancias. Por eso el SSE propio solo es válido para mock o un proceso único, no para la instancia de producción.

Opciones para el titular: (1) adoptar Ably según doc 03 y implementar el endpoint de token restringido; (2) mantener SSE propio solo si la instancia se despliega en un proceso persistente, lo que contradice doc 03 y debe quedar registrado como nueva decisión. En ambos casos hay que ajustar `env.ts` y la plantilla. Hasta decidir, no se implementa ninguna de las dos.

## 10. Cierre de ai-pipeline y del webhook de WhatsApp (E7)

**ai-pipeline (cerrado).** `aiPipelineJob` (`packages/mock/src/ai.ts`) llama a `runAiRequest` (`packages/core/src/use-cases/ai-run.ts`), que ejecuta `runAiPipeline` con los puertos del contenedor y el LLM simulado. La decisión (enviar, borrador o escalar) la aplica el pipeline con `dispatchMessage`. La función Inngest `ai-pipeline` (`apps/web/src/lib/inngest/functions.ts`) usa el id del evento como clave de deduplicación y tiene concurrencia 1 por `conversationId`. En mock, `attachAiRunHandler` registra `ai.run.requested` en el JobPort en proceso.

- Idempotencia: `AiRunDedupePort` reserva el id del evento. Un evento repetido devuelve `duplicate` y no envía nada. Un error reintentable o una excepción liberan la reserva para que el reintento ejecute.
- Adaptador en mock: `MemoryAiRunDedupe`, en memoria. **Pendiente (E5/E7):** restricción única en base de datos. No se añadió al `AiRunRepository` para no tocar `packages/db`.
- Configuración de mock (`MOCK_AI_CONFIG`): precios de prueba y límite diario ilustrativo. El modelo y los precios reales dependen del proveedor (E9, §5 de e9-motor-ia.md).
- Pruebas: `packages/mock/test/ai-run.test.ts` (envío con ventana abierta, borrador con ventana cerrada, duplicado, error reintentable y clave vacía).

**Webhook de WhatsApp (cerrado en mock).** Ruta `apps/web/src/app/api/webhooks/whatsapp/route.ts`; lógica en `apps/web/src/lib/webhooks/whatsapp.ts`. Usa `handleWebhookPost` y `handleWebhookVerification` de `@agency/channel-cloud-api` y `processInboundJob` como puerto de persistencia.

| Caso | Respuesta |
|---|---|
| GET con `hub.verify_token` correcto y `hub.mode=subscribe` | 200 con el `hub.challenge` en texto plano |
| GET con modo distinto de `subscribe`, verify token incorrecto o `WHATSAPP_VERIFY_TOKEN` vacío | 403 |
| POST sin firma, con firma falsa o sin `WHATSAPP_APP_SECRET` | 401, sin persistir |
| POST con cuerpo mayor de 1 MB | 413 |
| POST válido | 200, mensaje persistido |
| POST reenviado (mismo id de mensaje de Meta) | 200, sin duplicar |
| Persistencia lanza | 503 sin detalles; el reintento de Meta persiste una sola vez |

- Secretos: solo desde el entorno (`WHATSAPP_APP_SECRET`, `WHATSAPP_VERIFY_TOKEN`). Están declarados vacíos en `.env.production.example`. Nunca se escriben en el repositorio. Las pruebas usan valores de prueba en `apps/web/playwright.config.ts`.
- Autenticación: **excepción documentada.** La ruta no usa sesión: el POST se autentica por firma y el GET por verify token. Si el middleware de sesión existe en la instancia, debe excluir `/api/webhooks/whatsapp`. El middleware no se tocó en E7.
- Pruebas: `apps/web/tests/e2e/webhook-whatsapp.spec.ts`. Cinco pruebas en proceso (a–e) con persistencia real del contenedor mock, y tres HTTP contra el servidor base (GET challenge, GET 403, POST 401).

**Pendiente (no verificado):**
- La ruta no usa Inngest: persiste de forma síncrona en el contenedor mock (los estados y el disparo de IA están cerrados en §11).
- Base de datos real, Meta real, App Secret y verify token reales, ventana de reintentos de Meta y CLI de Inngest: sin verificar.

## 11. Cierre de E7: disparo de IA y estados de entrega (en mock)

**Disparo de IA por mensaje entrante (cerrado).** `ingestInbound` (`packages/core/src/use-cases/messaging.ts`) emite `ai.run.requested` por el puerto de jobs cuando la conversación está en `AI_ON` al persistir el mensaje.

- Id del evento determinista por mensaje: `ai-run:<messageId>`. Los datos llevan `eventKey` con ese mismo valor, porque el manejador en proceso no recibe el id del evento.
- Idempotencia en dos capas: un reenvío del webhook devuelve `duplicate` antes de emitir (el id externo ya existe), y el pipeline deduplica por `eventKey` (`runAiRequest`).
- Orden: la emisión va después de persistir el mensaje y antes de `markProcessed`. Si la emisión lanza, el evento queda sin `processed_at`, el webhook responde 503 y el barrido de reconciliación reemite con el mismo id, sin crear otro mensaje.
- Limitación: en mock el manejador de IA corre dentro de la emisión, así que el pipeline se ejecuta antes de que la ingesta publique `message.created`. Con un JobPort asíncrono (Inngest) el orden se invierte; el cliente aplica por `seq`.

**Estados de entrega (cerrado).** `applyDeliveryStatus` (`packages/core/src/use-cases/receipts.ts`) aplica `sent`, `delivered`, `read` y `failed` al mensaje saliente con ese `providerMessageId` (el `id` del webhook de Meta, que es el wamid guardado por el relay).

- Transición: `nextDeliveryStatus` (`packages/core/src/domain.ts`) usa la tabla `messageCanTransition`. Un recibo repetido o retrasado no aplica (read no pasa a delivered). `failed` aplica antes de `delivered` y se ignora después.
- Marcas: `deliveredAt` y `readAt` con el instante del recibo; `failed` guarda `error` con el código del proveedor.
- Visibilidad: se publica `message.status` en `conv:{id}` tras el cambio.
- Mensaje desconocido: el caso de uso responde `unknown_message`; el webhook responde 200 y registra el estado sin error.
- Desvío respecto al plan: el id de correlación es `providerMessageId` (wamid), no `clientRef`. Meta no devuelve nuestro `clientRef`; el `clientRef` interno sigue siendo nuestro.
- Límite conocido: si el recibo llega antes de que el relay guarde el `providerMessageId` (el mensaje sigue en `sending`), se responde `unknown_message` y el recibo se pierde. Pendiente de cerrar con reintento o reconciliación.
- Los adaptadores reales (`packages/db`) deben implementar `MessageReceiptRepository` con CAS sobre el estado leído.

**Verificación (mock).** Pruebas de core en `packages/core/test/ai-trigger.test.ts` y `packages/core/test/receipts.test.ts`. Pruebas de webhook en `apps/web/tests/e2e/webhook-whatsapp.spec.ts` (en proceso, sin servidor de Meta).

## 12. Cableado live en apps/web, estabilidad de E2E y bloqueos (2026-11-06)

**Qué se cableó en apps/web.**

- `lib/runtime.ts`: en `DATA_MODE=live` el contenedor es `createLiveContainer` (Postgres por `DATABASE_URL`). `loadEnv` exige las variables de nivel 0 de live y falla con la lista de nombres que faltan. Un arranque fallido no queda cacheado. Mock sin cambios.
- `instrumentation.ts`: al arrancar, comprueba el entorno y registra `runtime.config_invalid` con los nombres de variables (sin valores). No aborta el arranque, para que `/setup` siga disponible.
- Better Auth en live (`lib/auth/better-auth.ts`): adaptador Drizzle sobre la conexión del contenedor (tablas `user`, `session`, `account`, `verification` de la migración 0003). Sin cookie de sesión no se abre la base.
- Fallo cerrado: una lectura de sesión que falla (configuración incompleta o base no disponible) responde sin sesión (401 o redirección a `/acceso`) y registra `auth.live_session_failed` a nivel error, con el motivo. Sign-in responde 503 con `auth.route_unavailable` en el registro. No hay 401 silencioso: el motivo siempre queda en el registro.
- `inbox/page.tsx`: la bandeja usa la organización de la sesión (en mock sigue siendo la demo).
- `webhooks/whatsapp.ts`: `applyDeliveryStatus` recibe `{ uow: container.uow }` (corrige el typecheck de E5).
- Tipos: `AppContainer = MockContainer | LiveContainer` en `lib/runtime.ts`.

**Estabilidad de las capturas 08/09 y de bandeja.spec (causa y corrección).**

- Síntoma: el mensaje del operador queda en `data-status="sending"` con `data-message-id="pending-…"` y `expect` agota su plazo de 5 s. El POST de envío no había terminado (o había fallado sin respuesta).
- Causa de la espera: la primera petición a una ruta de `next dev` la compila. Con 11 servidores de desarrollo y 8 workers en paralelo, la compilación de la ruta de envío supera el plazo de `expect`. Las pruebas esperaban el estado final con un plazo fijo, no con la respuesta del envío.
- Causa de la falta de salida: si el `fetch` del envío lanzaba excepción, `handleSendMessage` dejaba el mensaje `pending-*` en `sending` para siempre. Eso sí es defecto de la aplicación.
- Corrección en la aplicación: `sendAndSync` (`app/inbox/inbox-mock-page.tsx`) marca el mensaje como `unknown` si no hay respuesta válida y después recarga la bandeja.
- Corrección en las pruebas: `sendResponse(page)` (`tests/e2e/helpers.ts`) espera la respuesta del POST antes de comprobar el estado final. Se usa en capturas 08/09 y en bandeja (envío, fallo, desconocido).
- Verificación: dos ejecuciones seguidas de `pnpm test` del monorepo en verde sin `DATABASE_URL` (web: 172 pasan, 10 se saltan por requerir Postgres). Con `DATABASE_URL` y el contenedor local, `test:pg` de db pasa 19 de 19 y las pruebas Postgres de web pasan salvo las marcadas `fixme`.

**Bloqueos (resueltos el mismo día, ver `docs/decisions/e5-base-de-datos.md`, §13).**

1. **Bandeja live.** `conversations.listByOrganization` y `aiDrafts.listByConversation` están en los puertos de core y en los repositorios de db con paginación keyset. `inbox-view.ts` compila y `pnpm typecheck` de web pasa.
2. **Migraciones en el bundle de Next.** `packages/db/src/migrate.ts` ya no usa `__dirname`. `resolveMigrationsFolder()` resuelve la carpeta (`MIGRATIONS_DIR`, `require.resolve` del paquete o búsqueda hacia arriba). El sign-in live funciona contra Postgres local.
3. **Carrera de recibos.** Tabla `pending_receipts` (migración 0005) y `drainPendingReceipts` en el relay. `webhook-live-pg.spec.ts` prueba la carrera a través de `relayOutbox`: el canal entrega `delivered` durante `send`, antes de que el relay guarde el wamid.

**Pruebas live de web (Postgres 17 local, `DATABASE_URL`).** `auth-live-session.spec.ts` (4) y `webhook-live-pg.spec.ts` (6). Sin `DATABASE_URL` se saltan. Las pruebas de sesión no migran la base: la migra el servidor livePg al arrancar, porque migrar desde cada worker a la vez choca (`pg_type` duplicado). La prueba de bandeja usa una organización nueva y vacía: comprueba la carga desde Postgres y el estado vacío, no filas renderizadas.

**Límites que quedan.** Neon no está verificado. `pending_receipts` no caduca. En live no se han probado en E2E el envío desde la UI, la aprobación de borradores ni el CRM.

## 13. Adaptador de Ably detrás del puerto (cliente simulado)

**Decisión.** Ably pasa de diferido a implementado (opción 1 de §9, punto c), con cliente simulado. Sin llamadas de red a Ably. La validación con Ably real queda pendiente de la cuenta del titular (`docs/deploy/checklist.md`, §5).

**Dónde está y por qué.**

- Paquete nuevo `packages/realtime-ably` (`@agency/realtime-ably`). No va en `apps/web` porque la regla `web-no-sdk-de-proveedor` de `.dependency-cruiser.cjs` prohíbe importar `ably` desde la presentación. El paquete sigue la plantilla de `packages/channel-cloud-api`.
- Dependencia: `ably@2.30.0`, fijada exacta (`-E`). Es la última versión publicada según `npm view ably version` (publicada el 2026-10-22). Está en `packages/realtime-ably/package.json`; `apps/web` depende de `@agency/realtime-ably` con `workspace:*`.
- Selección: `apps/web/src/lib/runtime.ts` con `apps/web/src/lib/realtime/mode.ts`. No se tocó `packages/db/src/live-container.ts`: el contenedor ya acepta `realtime` por opción, y `runtime.ts` es el único punto que lee el entorno (así lo dice su cabecera). Meter Ably en `packages/db` habría acoplado la persistencia a un proveedor.
- `REALTIME_MODE`: `sse` (por defecto) o `ably`. Un valor desconocido impide arrancar. `ably` exige `DATA_MODE=live` y `ABLY_API_KEY`.

**Qué hace.**

- `AblyRealtimeAdapter.publish(channel, event)` (`packages/realtime-ably/src/adapter.ts`): valida el evento con `RealtimeEventV1`; el canal debe ser `org:{organizationId}:inbox` o `conv:{conversationId}` del propio evento; el nombre del mensaje Ably es el `type`; el tamaño máximo es 64 KB.
- `createTokenRequest({ organizationId, conversationIds })`: capacidad `{"org:{id}:inbox":["subscribe"],"conv:{id}":["subscribe"]}`. Nunca `publish` ni `presence`: solo el servidor publica. TTL de 1 hora.
- `GET /api/realtime/token` (en `ably`; `POST` también). Exige `inbox:read`: sin sesión 401, sin permiso 403. El parámetro `organizationId` distinto del de la sesión da 403. Cada `conversationId` (repetible, UUID, máximo 50) que no pertenezca a la organización da 403 con `CHANNEL_FORBIDDEN`, el mismo código que si no existe. La respuesta es `{ provider, tokenRequest, channels, expiresAt }` con `Cache-Control: no-store`. Un fallo del proveedor da 503 `REALTIME_UNAVAILABLE`.
- En `sse`: el `POST` sigue igual (token simulado) y el `GET` responde 404.
- Cliente: `createAblyRestClient(apiKey)` envuelve `Rest` del SDK. El adaptador recibe la interfaz `AblyClientLike` (`publish`, `createTokenRequest`), así que las pruebas inyectan un simulado.

**Redacción de la clave.** El adaptador no escribe logs. Sus errores tienen mensaje fijo y un código, y no reenvían el mensaje del proveedor. La ruta registra solo el código. La respuesta contiene el TokenRequest firmado (`keyName`, `mac`, `nonce`), nunca la clave. Límite conocido: `apps/web/src/lib/log/redact.ts` redacta por nombre de campo (`ablyApiKey` se redacta) y por patrones de otros proveedores, pero no reconoce el formato de Ably (`appId.keyId:secret`). Por eso la clave no se registra en ningún punto, en lugar de confiar en el filtro.

**Pruebas.**

- `packages/realtime-ably/test` (20 pruebas, cliente simulado): (a) publicación en `org:{id}:inbox` y `conv:{id}` con `RealtimeEventV1`; (b) capacidades `subscribe` y ausencia de otras organizaciones; (e) la clave no aparece en resultados ni errores, ni siquiera si el proveedor la cita.
- `apps/web/tests/e2e/realtime-ably-token.spec.ts` (13 pruebas, funciones puras): (d) `sse` sin adaptador y selección por modo; (b) ámbito del token (otra organización y conversaciones ajenas o malformadas); (c) sin sesión, 401; (e) redacción de la línea de log.
- No hay prueba HTTP de la ruta en modo `ably`: exige `DATA_MODE=live` con Postgres y claves. Queda pendiente junto con la instalación real (§9).

**Pendiente (no hecho en este bloque).**

1. Validación con Ably real: falta la cuenta del titular. Nada de esto se ha probado en red.
2. Cliente web: la bandeja sigue suscrita por SSE (`apps/web/src/lib/use-conversation-stream.ts`). Con `REALTIME_MODE=ably` el contenedor publica en Ably, así que `GET /api/realtime/stream` no recibe eventos y `realtimeBusOf` falla. Hace falta suscribirse a Ably con el TokenRequest. Mientras tanto, usar `sse`.
3. Recuperación por `seq` en Ably: el historial de Ably y la reproducción de `since` no están portados. El corte de red con Ably no tiene la garantía de §6.3 de `docs/03-mensajeria.md` hasta que se haga el punto 2.
4. `packages/core/src/env.ts` sigue exigiendo `ABLY_PUBLIC_KEY` y `ABLY_SECRET` en live, aunque el adaptador solo usa `ABLY_API_KEY`. Quitarlas toca core y queda fuera de este bloque.
5. Presencia en `conv:{id}` y el canal `gateway:{channelId}` (doc 03, §6.1): no implementados.

