# E6: jobs con reintentos y realtime con recuperación por seq

Estado: aceptada (cierre de E6 en modo local). Ámbito: `packages/core/src/jobs`, `packages/core/src/use-cases/messaging.ts` (relay e ingesta), `packages/mock` (realtime, jobs, repos y contenedor), `apps/web/src/lib/inngest`, `apps/web/src/lib/realtime-sse.ts`, `apps/web/src/app/api/realtime`, `apps/web/src/app/api/inngest`.

## 1. Desviaciones del plan (doc 07, E6)

| Plan | Lo implementado | Motivo |
|---|---|---|
| Ably en cuenta de desarrollo (canales `org:{id}:inbox`, `conv:{id}`, token restringido) | **Fuera.** Realtime por SSE propio, en proceso, con buffer por canal. El endpoint `/api/realtime/token` sigue devolviendo un token simulado. | Decisión del proyecto (`estado.md`): realtime SSE local, sin cuentas externas. |
| Servidor de desarrollo de Inngest (`inngest dev`) | El cliente y las 5 funciones están registradas en `/api/inngest` (GET responde en modo dev). **El CLI no se ejecutó**: el paquete `inngest-cli` no descarga su binario en este entorno. | Sin sudo ni red para el binario. Pendiente de verificar con el CLI real. |
| `source-sync` | Stub explícito: `sourceSyncJob` devuelve `NOT_IMPLEMENTED` y no sincroniza nada. Probado en `packages/mock/test/jobs.test.ts`. | Los conectores son E10. |
| `ai-pipeline` | Stub explícito: `aiPipelineJob` devuelve `NOT_IMPLEMENTED` y `dispatched: false`. | El motor de IA es E9; no se implementa aquí. |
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
| `ai-pipeline` | `ai.run.requested` | stub `NOT_IMPLEMENTED` |

Cada función envuelve el trabajo compartido de `@agency/mock` en `step.run`. El cliente usa `isDev` ligado a `NODE_ENV` (en producción exige `INNGEST_SIGNING_KEY`).

## 7. Límites conocidos

- Ningún productor live emite todavía `inbound.received` ni `outbox.kick`: el webhook real es E7.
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

**(c) Ably: decisión pendiente para E12.** Realtime sigue en SSE propio (esta sección, §1). El titular ha decidido dejar la elección de Ably para el final de E12. Efectos mientras esté pendiente:

- `packages/core/src/env.ts` exige `ABLY_API_KEY`, `ABLY_PUBLIC_KEY` y `ABLY_SECRET` en `DATA_MODE=live`. Una instancia de producción no arranca sin ellas aunque no use Ably.
- `.env.production.example` las lista vacías por esa razón.
- doc 06, nivel 1, prevé `ably.api_key` en la tabla `secrets`. Se contradice con lo anterior.
- `/api/realtime/token` devuelve un token simulado. Con Ably real habría que implementar el endpoint de capacidades restringidas.
- El diseño de doc 03 (§6.4, "Por qué no SSE propio") descarta el SSE propio porque Vercel no mantiene conexiones persistentes de forma fiable. El bus de E6 (`InProcessRealtime`) guarda el buffer en memoria del proceso: en un despliegue serverless, cada instancia tendría su propio buffer y los eventos no llegarían entre instancias. Por eso el SSE propio solo es válido para mock o un proceso único, no para la instancia de producción.

Opciones para el titular: (1) adoptar Ably según doc 03 y implementar el endpoint de token restringido; (2) mantener SSE propio solo si la instancia se despliega en un proceso persistente, lo que contradice doc 03 y debe quedar registrado como nueva decisión. En ambos casos hay que ajustar `env.ts` y la plantilla. Hasta decidir, no se implementa ninguna de las dos.
