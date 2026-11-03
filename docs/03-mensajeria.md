# 03 — Mensajería: ingesta, idempotencia, envío, realtime y canales

## 1. Contrato canónico de entrada

Todo adaptador convierte su payload a `InboundEvent` (Zod, `packages/contracts`):

```ts
export const InboundEventV1 = z.object({
  schemaVersion: z.literal(1),
  organizationId: z.uuid(),
  channelId: z.uuid(),
  provider: ChannelProvider,
  providerEventId: z.string().min(1),       // clave de deduplicación
  providerMessageId: z.string().min(1).nullable(),
  externalContactId: z.string().min(1),     // teléfono E.164, IGSID, JID
  contactDisplayName: z.string().nullable(),
  occurredAt: z.iso.datetime(),             // momento del proveedor
  direction: z.literal('inbound'),
  content: z.discriminatedUnion('type', [
    z.object({ type: z.literal('text'), text: z.string().max(10_000) }),
    z.object({ type: z.literal('media'), kind: MediaKind, mediaRef: MediaRef, caption: z.string().nullable() }),
    z.object({ type: z.literal('location'), lat: z.number(), lng: z.number(), label: z.string().nullable() }),
    z.object({ type: z.literal('interactive'), replyId: z.string(), title: z.string() }),
    z.object({ type: z.literal('unsupported'), rawType: z.string() }),
  ]),
  raw: z.unknown().optional(),              // solo referencia; el payload completo va a inbound_events
});
```

`OutboundMessage` sigue el mismo principio y contiene `clientRef` (= `messages.id`), `content` (texto o media), `typingDelayMs` y `windowPolicy`.

## 2. Ingesta (ruta de webhook)

Route handler `POST /api/webhooks/[provider]/[channelId]`. Pasos, en orden fijo:

1. **Límite de tamaño y tiempo.** Rechazar cuerpos > 1 MB con 413.
2. **Verificación de firma** con `ChannelPort.verifyInbound`:
   - Cloud API / Instagram: `X-Hub-Signature-256` con HMAC-SHA256 y el app secret. Comparación en tiempo constante.
   - Gateway Baileys: HMAC del cuerpo con el secreto del gateway (`gateway.<id>.shared_secret`, en la tabla `secrets`), cabecera de timestamp y `GATEWAY_ID`, rechazo si el desfase es mayor a 5 minutos (anti-replay).
   - Si falla: 401, sin persistir nada, log con IP y motivo.
3. **Verificación de suscripción** (`GET` de Meta con `hub.challenge`) en la misma ruta.
4. **Parseo y validación** con Zod. Eventos no reconocidos se persisten como `unsupported`, nunca se descartan en silencio.
5. **Persistencia raw idempotente:**
   ```sql
   insert into inbound_events (id, organization_id, channel_id, provider_event_id, payload_raw, signature_verified, received_at)
   values (...) on conflict (channel_id, provider_event_id) do nothing returning id;
   ```
   Si no devuelve fila, es un duplicado: responder 200 sin encolar.
6. **Emisión del evento** `inbound.received` a Inngest con `id = inbound:{channelId}:{providerEventId}`. Inngest deduplica por ID de evento dentro de su ventana.
7. **Responder 200 OK.** Objetivo: < 200 ms en p95. Nada del procesamiento ocurre antes de esta respuesta.

Si el paso 6 falla después del paso 5, el evento queda en `inbound_events` con `processed_at null`. Un barrido periódico (`inbound.reconcile`, cada minuto) reemite los pendientes. Así no se pierde nada aunque Inngest no responda en ese instante.

## 3. Procesamiento de entrada (función Inngest)

Función `process-inbound`, con `concurrency: { key: "event.data.conversationKey", limit: 1 }`. La clave es `channelId:identityId`, por lo que cada conversación se procesa en serie y conversaciones distintas en paralelo.

| Paso | Transacción | Contenido |
|---|---|---|
| `persist` | Sí | Upsert de `contacts` y `contact_identities`; upsert de `conversations`; `update conversations set last_seq = last_seq + 1 ... returning last_seq`; insert de `messages` con `on conflict (conversation_id, client_ref) do nothing`; insert en `outbox` del evento `conversation.updated`; marcar `inbound_events.processed_at` |
| `realtime` | No (publish tras commit) | Publicar `message.created` en `conv:{id}` y `conversation.updated` en `org:{id}:inbox` |
| `route` | Sí | Decidir según `automode`: si `HUMAN`, terminar; si `AI_ON`, emitir `ai.run.requested` |

Ninguna llamada a LLM ni a canal ocurre dentro de una transacción de base de datos. Regla de la arquitectura.

## 4. Envío saliente y outbox

### 4.1 Intención de envío

Tanto el humano como la IA producen una `OutboundIntent`. Ambos caminos usan el mismo caso de uso `dispatchMessage`:

```
dispatchMessage({ conversationId, intent, expectedVersion | null, actor })
```

- Si `actor` es IA, `expectedVersion` es obligatorio (versión que la IA leyó al comenzar).
- Si `actor` es humano, `expectedVersion` es `null`; el humano envía en `HUMAN` o en `AI_ON` (en ese caso también pasa a `HUMAN` automáticamente, ver máquina de estados).

### 4.2 Transacción de despacho (la solución a la condición de carrera)

```sql
begin;
  -- 1. CAS: solo avanza si el hilo sigue en el estado que la IA leyó
  update conversations
     set version = version + 1, last_seq = last_seq + 1, updated_at = now()
   where id = :conv and organization_id = :org
     and automode = 'AI_ON' and version = :expected          -- caso IA
  returning last_seq;
  -- si 0 filas: cancelar; guardar ai_drafts (reason = 'automode_changed')

  -- 2. Insert del mensaje en estado queued
  insert into messages (..., status, client_ref, seq) values (..., 'queued', :id, :seq);

  -- 3. Insert en outbox
  insert into outbox (kind, dedupe_key, payload, next_attempt_at)
  values ('message.send', :id, :payload, :scheduled_at)     -- scheduled_at = now + jitter
  on conflict (kind, dedupe_key) do nothing;
commit;
```

Para envíos humanos se omite el CAS, pero la transacción sigue incrementando `version`, de modo que cualquier intento de IA en vuelo quede invalidado. El `version` cambia cada vez que un humano escribe o cambia el automode.

**Por qué esto cierra la carrera.** La comprobación de automode y la intención de envío ocurren en la misma transacción. Si un humano actúa después del commit, su acción incrementa `version` y el mensaje de IA ya está en outbox; el relay lo reclama antes de enviar. Para cerrar esa última ventana, el relay revalida `automode`, `version` y el estado del mensaje justo antes de llamar al canal.

### 4.3 Jitter humano

`scheduled_at` se calcula con la política de la organización:

- Retardo base aleatorio (p. ej. 1.5–4 s) más tiempo de "escritura" proporcional a la longitud del texto, con tope.
- Si el canal `supportsTyping`, el relay envía el indicador de escritura antes de esperar.
- Los envíos humanos no tienen jitter.
- La espera se implementa con `step.sleepUntil` de Inngest, no con `setTimeout`.

### 4.4 Relay del outbox

Función Inngest `outbox-relay`, disparada por cron cada 10 s y por el evento `outbox.kick` después de cada commit. Reclama lotes con:

```sql
update outbox set status = 'claimed', claimed_by = :worker, claimed_until = now() + interval '60 seconds'
where id in (
  select id from outbox
  where status in ('pending','retry') and next_attempt_at <= now()
  order by next_attempt_at
  limit 50
  for update skip locked
) returning *;
```

Para cada registro `message.send`:

1. Revalidar: conversación en `AI_ON` si el origen es IA, `version` sin cambios, mensaje en `queued`. Si no, marcar `canceled` y crear `ai_drafts` si corresponde.
2. Marcar mensaje `sending` (transacción corta).
3. Llamar `ChannelPort.send(msg)` con `clientRef` como clave de idempotencia cuando el canal sea `idempotentSend`.
4. Resultado:

| Resultado | Acción |
|---|---|
| Éxito | Mensaje `sent` con `provider_message_id`; outbox `done` |
| Error transitorio (5xx, timeout antes de enviar, rate limit) | Outbox `retry` con backoff exponencial y jitter; máximo 8 intentos |
| Error permanente (número inválido, fuera de ventana, plantilla requerida) | Mensaje `failed` con `error`; outbox `dead`; notificación al operador |
| **Resultado desconocido** (timeout después de enviar) | Mensaje `unknown`. **No se reenvía a ciegas.** Se consulta `fetchStatus` o se espera el webhook de estado. Si el canal no ofrece ninguna de las dos, el operador decide desde la UI |

**Regla de oro:** un envío con resultado desconocido nunca se reintenta automáticamente en un canal que no sea `idempotentSend`. Un doble mensaje a un cliente es peor que un mensaje perdido que el operador puede reenviar.

5. Publicar `message.status` tras el commit.

### 4.5 Ventana de atención y plantillas

El caso de uso consulta `customerWindowHours` y `last_inbound_at`. Si la ventana está cerrada:

- Texto libre: bloqueado con error de dominio `WINDOW_CLOSED`.
- Plantilla: solo si el canal `supportsTemplates` y la plantilla está aprobada para la organización.
- La UI muestra el estado de la ventana y el tiempo restante.

Esto aplica a cualquier canal con ventana; en canales sin ventana (`null`) no hay restricción.

## 5. Máquinas de estado

### 5.1 Automode de conversación

```
          operador toma el hilo / escalado por validador / política
   AI_ON ─────────────────────────────────────────────────────────► HUMAN
     ▲                                                                 │
     └──────────── operador devuelve a IA (acción explícita) ──────────┘
                    o temporizador de política (opcional, con auditoría)
```

- Transiciones válidas solo por casos de uso que registran `automode_reason` y `audit_log`.
- Un envío humano en `AI_ON` cambia el estado a `HUMAN` en la misma transacción. Así no hay ambigüedad sobre quién responde.
- La IA nunca cambia `HUMAN` a `AI_ON`.

### 5.2 Estado de mensaje

```
received ─► (inbound: terminal)
queued ─► sending ─► sent ─► delivered ─► read
   │          │        │
   │          ├─► failed (terminal, con error)
   │          └─► unknown ─► sent | failed   (por reconciliación o decisión humana)
   └─► canceled (terminal)
draft ─► queued (aprobación humana)  | canceled
```

### 5.3 Outbox

```
pending ─► claimed ─► done
   ▲          │
   │          ├─► retry ─► claimed ...
   │          └─► dead (agotó intentos o error permanente)
   └── (reencolado manual desde la UI, con auditoría)
```

### 5.4 Estado de ai_run y ai_draft

`ai_runs.status`: `running → ok | error | timeout | canceled`.
`ai_drafts.status`: `pending → approved → sent` o `pending → rejected | superseded`.

## 6. Realtime

### 6.1 Canales Ably

| Canal | Quién se suscribe | Eventos |
|---|---|---|
| `org:{orgId}:inbox` | Usuarios con acceso a la organización | `conversation.updated`, `conversation.created`, `unread.changed` |
| `conv:{conversationId}` | Usuarios con acceso al hilo | `message.created`, `message.status`, `automode.changed`, `draft.created`, `ai.step` |
| Presencia en `conv:{id}` | Usuarios viendo el hilo | `presence` (mirando, escribiendo) |
| `gateway:{channelId}` | Solo el gateway de ese canal (token restringido) | Comandos `message.send` desde el Core; acks `message.accepted` / `message.error` desde el gateway |

Los tokens se emiten en `/api/realtime/token` con capacidades mínimas calculadas desde `resource_grants`. Un token nunca concede `publish` a clientes; solo los servidores publican.

### 6.2 Envelope de evento

```ts
export const RealtimeEventV1 = z.object({
  v: z.literal(1),
  type: z.string(),
  organizationId: z.uuid(),
  conversationId: z.uuid().optional(),
  seq: z.number().int().nonnegative().optional(),   // secuencia de mensaje cuando aplica
  correlationId: z.string(),
  emittedAt: z.iso.datetime(),
  payload: z.unknown(),                              // validado por Zod según type
});
```

### 6.3 Reglas de entrega

- **Publicación posterior al commit.** Solo el relay del outbox publica, después de confirmar la transacción. Nunca dentro de la transacción.
- **Orden por seq.** El cliente conserva `lastSeq` por conversación. Si recibe `seq > lastSeq + 1`, pide `GET /api/conversations/:id/messages?afterSeq=lastSeq` antes de aplicar el evento.
- **Reconexión.** Al reconectar, el cliente pide el delta desde `lastSeq` y, si el gap es mayor que el historial del canal de Ably, recarga la conversación completa.
- **Escritura optimista del humano.** La UI inserta el mensaje con `clientRef` temporal; el evento `message.created` con el mismo `clientRef` lo reemplaza. Si `message.status` llega como `failed`, la UI muestra el error sin borrar el texto.
- **Idempotencia del cliente.** Los eventos se aplican por `(conversationId, seq, type)`; duplicados se ignoran.
- **Presencia no es verdad.** La presencia sirve para evitar respuestas simultáneas de humanos. El bloqueo real lo da el CAS del servidor.

### 6.4 Por qué no SSE propio

Vercel no mantiene conexiones persistentes de forma económica ni fiable. Ably resuelve reconexión, presencia y entrega; el costo de un proveedor gestionado es menor que mantener un servicio de WebSocket propio.

## 7. Adaptadores de canal

### 7.1 `cloud-api` (WhatsApp Business Platform, Cloud API)

- Capacidades: `customerWindowHours: 24`, `supportsTemplates: true`, `idempotentSend: false` (se usa `clientRef` en registro propio y reconciliación por webhook de estado), `deliveryGuarantee: 'webhook-status'`.
- Envío: `POST /{phone_number_id}/messages`. Plantillas con variables validadas contra el esquema de la plantilla antes de enviar.
- Webhooks: mensajes entrantes y estados (`sent`, `delivered`, `read`, `failed`). Los estados se mapean a `message_receipts` y actualizan `messages.status` con reglas de avance monótono (nunca retroceder de `read` a `delivered`).
- **Sincronía:** Meta reintenta los webhooks que no reciban `200` durante una ventana limitada (verificar el valor vigente en la documentación de Meta). No hay endpoint general para recuperar mensajes entrantes pasados, así que la base del sistema es la única copia. Sin Baileys no hay ningún equipo doméstico en la ruta: los puntos de falla son Vercel, Neon, Inngest y Ably. Por eso:
  - Si la base no responde al persistir el evento crudo, el webhook devuelve `503` (no `200`) para que Meta reintente.
  - Si Inngest o Ably fallan después de persistir, no se pierde nada: el evento queda en `inbound_events` y el barrido `inbound.reconcile` lo reemite.
  - Backups PITR de Neon y monitoreo de la ingesta.
  - Una caída de cualquiera de las cuatro plataformas más larga que la ventana de reintentos de Meta sí puede producir pérdidas. Eso se mitiga con la disponibilidad de cada proveedor y con la verificación de su estado en `/admin/health`.

Si se usa coexistencia, el teléfono conserva una copia.
- Gestión de número: se soporta registro de múltiples números por organización (`channels`). La coexistencia con la app de WhatsApp Business, si Meta la mantiene disponible para el caso, se configura como capacidad del canal, no como excepción en el núcleo.
- Límites de calidad y de conversaciones: el adaptador lee el estado de calidad del número y lo publica en `channel_health_events`; si baja de umbral, el canal pasa a `degraded` y el automode se fuerza a `HUMAN` por política.

### 7.2 `instagram-graph` (Messenger Platform para Instagram)

- Capacidades: `customerWindowHours: 24` (las etiquetas de mensaje humano extienden el alcance según la política de Meta vigente; el adaptador lo lee de la configuración, no lo hardcodea), `supportsTemplates: false`, `supportsTyping: true`, `deliveryGuarantee: 'webhook-status'`.
- Webhooks: suscripción a `messages`, `messaging_postbacks`, `message_reads` y `message_deliveries` según disponibilidad de la cuenta.
- El adaptador es agnóstico al tipo de cuenta: recibe `channelId`, credenciales y capacidades de configuración.

### 7.3 `baileys-gateway` (sesión WhatsApp Web no oficial)

Servicio independiente en `apps/gateway-baileys`, desplegado en la máquina local del cliente o en un VPS (doc 06, sección 5). Responsabilidades:

- Mantener el socket con `@whiskeysockets/baileys`, con reconexión exponencial y sesión cifrada en disco (`GATEWAY_ENCRYPTION_KEY`).
- **Recibir eventos entrantes:** los convierte a `InboundEvent`, los firma con HMAC y hace `POST` saliente a `APP_URL`. No requiere puertos abiertos.
- **Recibir comandos de envío:** se suscribe al canal de Ably `gateway:{channelId}` con un token que solo permite suscribirse a ese canal y publicar acks en él. Cada comando trae `clientRef`; el gateway responde con `{ accepted, providerMessageId }` o con un error clasificado.
- **Respaldo de comandos:** si Ably no está disponible, consulta `GET /api/gateway/commands` cada pocos segundos con la misma firma.
- **Latidos:** publica estado cada 30 s (versión, conexión con WhatsApp, cola, último error).
- Reportar eventos de salud (`QR requerido`, `sesión cerrada`, `bloqueo sospechado`) como `channel_health_events`.
- Cola local de salida con concurrencia 1 por JID y pausas configurables. El Core ya aplica jitter; la cola del gateway evita ráfagas si hay reintentos múltiples.
- Persistencia local cifrada de `clientRef → providerMessageId` para responder `fetchStatus` sin depender de la memoria del proceso.
- Brechas de sincronización: si detecta saltos en la secuencia de mensajes de una conversación tras reconectar, lo reporta al Core, que lo registra en la conversación.

Capacidades declaradas: `customerWindowHours: null`, `supportsTemplates: false`, `idempotentSend: false`, `deliveryGuarantee: 'none'` o `'provider-ack'` según la versión de la librería, `supportsTyping: true`.

**Mensajes no procesados mientras el gateway está apagado.** El mensaje sigue existiendo en WhatsApp (el teléfono del titular es la copia de referencia), pero el sistema no lo vio: no entra a la bandeja ni dispara la IA. Baileys no garantiza recuperarlo al reconectar; puede llegar un historial parcial. El sistema detecta el hueco por la secuencia de mensajes y lo marca en la conversación, para que el operador lo atienda desde el teléfono o desde WhatsApp Web. Esto afecta a la automatización y a la bandeja, no al contenido del chat.

**Riesgo declarado.** Este adaptador opera fuera de los términos oficiales de WhatsApp. Puede producir restricciones o bloqueos del número. Mitigaciones de la arquitectura: número dedicado por canal, volumen limitado por política, cola con concurrencia 1, pausas aleatorias y alertas de salud. Ninguna mitigación elimina el riesgo; el operador lo acepta de forma explícita al crear el canal (se registra en `audit_log`). La arquitectura permite migrar cualquier número o cuenta a `cloud-api` sin cambios en el núcleo.

### 7.4 Contrato de pruebas de adaptadores

Cada adaptador debe pasar la misma suite de contrato (`packages/contracts/test/channel-contract.ts`):

- Verificación de firma: aceptar válida, rechazar alterada, rechazar fuera de ventana de tiempo.
- Parseo: fixtures reales anonimizados (grabados) para cada tipo de evento soportado.
- Envío: idempotencia cuando aplica; error permanente vs transitorio clasificado correctamente.
- Reconciliación: `fetchStatus` o webhook de estado produce transiciones válidas de la máquina de estados.
- Capacidades: el adaptador no devuelve capacidades que no implementa.

## 8. Resumen de garantías

| Garantía | Mecanismo |
|---|---|
| Entrada procesada una vez | `inbound_events` unique + ID de evento en Inngest |
| Salida sin duplicados por reintento | `client_ref` + outbox `dedupe_key` + regla de resultado desconocido |
| IA no responde tras intervención humana | CAS sobre `version` en la misma transacción + revalidación en relay |
| Sin efectos externos sin registro | Outbox en la misma transacción que el cambio de negocio |
| Orden de mensajes por conversación | `seq` asignado en transacción + concurrencia 1 por conversación |
| Realtime sin pérdidas visibles | Publicación posterior al commit + detección de gaps por `seq` |
| Ningún dato de canal filtrado al núcleo | Puertos con contratos Zod; adaptadores como únicos conocedores del proveedor |
