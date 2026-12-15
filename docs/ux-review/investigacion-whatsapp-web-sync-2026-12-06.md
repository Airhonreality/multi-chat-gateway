# Investigacion: como carga WhatsApp Web el historial y comparacion con Baileys / gateway

Fecha: 2026-12-06. Alcance: solo lectura. No se modifico el repo, no hay commits.

Leyenda: **VERIFICADO** = visto en codigo fuente, documentacion o proto citados. **SUPUESTO** = inferencia, dato secundario o sin confirmar contra WhatsApp en vivo.

---

## 0. Limites de la investigacion

- **WhatsApp Web (cliente oficial) no es legible desde fuera.** `https://web.whatsapp.com/` devuelve una pagina de "navegador no soportado" sin JS util (VERIFICADO). No se hizo ingenieria inversa del JS ofuscado ni de partes cifradas. Todo lo que se sabe de WA Web viene de comentarios de implementaciones que lo replican (Baileys, whatsapp-rust), que citan funciones internas de WA Web por nombre. Eso es SUPUESTO indirecto.
- **Fuentes primarias de protocolo:** proto `WAProto.proto` de Baileys (VERIFICADO) y codigo de whatsmeow y mautrix-whatsapp (VERIFICADO).
- **Algunas rutas no existen en la version actual:** `whatsmeow/historysync.go` y `mautrix/whatsapp/historysync.go` no figuran en el arbol de `main` (aparecen en resultados de busqueda antiguos). El equivalente actual de mautrix esta en `pkg/connector/backfill.go`.
- **Disco lleno:** durante la sesion el volumen de `/tmp` llego a 0 MB libres. Los ficheros temporales de descarga quedaron en `/tmp/wa-research`. No se borro nada porque no es un fichero del usuario ni del repo; conviene revisarlo.

---

## 1. Como carga WhatsApp Web el historial (paso a paso)

Lo que sigue es el flujo que se ve en las implementaciones de referencia. El comportamiento exacto de WA Web es SUPUESTO donde se indica.

### 1.1 Primera vinculacion (sincronizacion inicial)

1. El telefono principal envia al dispositivo vinculado un `protocolMessage` de tipo `HISTORY_SYNC_NOTIFICATION` con un `HistorySyncNotification` (VERIFICADO: `process-message.ts`, rama `HISTORY_SYNC_NOTIFICATION`).
2. El contenido llega de dos formas:
   - **Inline:** `initialHistBootstrapInlinePayload`, comprimido con zlib (VERIFICADO: `Utils/history.ts`, `downloadAndProcessHistorySyncNotification`).
   - **Blob cifrado:** se descarga con `downloadContentFromMessage(msg, 'md-msg-hist')`, se descomprime con inflate y se decodifica como `HistorySync` (VERIFICADO: `Utils/history.ts`, `downloadHistory`).
3. Un `HistorySync` trae: `syncType`, `chunkOrder`, `progress`, `conversations[]` (cada una con sus mensajes), `pushnames`, `phoneNumberToLidMappings`, etc. (VERIFICADO: `WAProto.proto`, mensaje `HistorySync`).
4. Baileys emite `messaging-history.set` con `chats`, `contacts`, `messages`, `syncType`, `isLatest`, `chunkOrder`, `progress`, `peerDataRequestSessionId` (VERIFICADO: `process-message.ts`, emision de `messaging-history.set`).
5. Solo se procesan los tipos en `PROCESSABLE_HISTORY_TYPES`, es decir `INITIAL_BOOTSTRAP`, `PUSH_NAME`, `RECENT`, `FULL`, `ON_DEMAND`, `NON_BLOCKING_DATA`, `INITIAL_STATUS_V3` (VERIFICADO: `Defaults/index.ts`). `shouldSyncHistoryMessage` por defecto devuelve `syncType !== FULL` (VERIFICADO: `Defaults/index.ts`).

### 1.2 Orden de los datos

- **Dentro del blob, entre conversaciones:** Baileys no ordena. `processHistoryMessage` recorre `item.conversations` en el orden recibido (VERIFICADO: `Utils/history.ts`).
- **Documentacion de Baileys:** dice que el historial llega "en trozos cronologicos inversos" (reverse chronological chunks) (VERIFICADO como afirmacion de la doc: `docs/concepts/events.mdx`). No hay codigo que lo garantice. SUPUESTO.
- **Dentro de una conversacion:** mautrix verifica que cada mensaje mas antiguo tenga timestamp anterior al mensaje previo, y corrige ("clamp") si no. Esto implica que la conversacion llega de mas reciente a mas antiguo (INFERIDO de la logica de `backfill.go`, lineas ~375-395; no hay comentario que lo diga).
- **Ordenacion propia en mautrix:** al crear portales usa `Conversation.GetRecent(limit, loginTS)`, es decir, ordena por actividad reciente en su base de datos, no en el orden del blob (VERIFICADO: `backfill.go`, `createPortalsFromHistorySync`).
- **Ordenacion fina:** `HistorySyncMsg.msgOrderId` (uint64) existe en el proto. Ninguna de las implementaciones revisadas lo usa. SUPUESTO que sea el orden exacto, sin verificar.

### 1.3 Completitud del paso inicial

Hay tres senales. Ninguna es fiable por si sola.

1. **`isLatest`** en Baileys: `isLatest = !creds.processedHistoryMessages?.length` (VERIFICADO: `process-message.ts`, linea ~555). Esto significa "es la primera notificacion de historial registrada en las credenciales", **no "es la ultima"**. La lista `processedHistoryMessages` nunca se vacia (VERIFICADO por el issue #2005, cuyo cuerpo describe el mismo codigo). Consecuencia: `isLatest` es `true` solo en la primera notificacion, y no indica fin de sincronizacion.
2. **`progress` (0-100) y `chunkOrder`:** Baileys considera completo el `RECENT` cuando `progress === 100` (VERIFICADO: `Socket/chats.ts`, bloque `RECENT with progress === 100`). El `INITIAL_BOOTSTRAP` se da por completo al recibirlo (VERIFICADO: mismo archivo, comentario "same as WA Web K function").
3. **Silencio:** si no llega `RECENT` con progreso completo, Baileys emite `paused` tras `HISTORY_SYNC_PAUSED_TIMEOUT_MS = 120000` ms sin nuevos chunks (VERIFICADO: `Defaults/index.ts` linea 140 y `Socket/chats.ts`). El comentario dice "like WA Web's handleChunkProgress" (SUPUESTO sobre el nombre de la funcion interna de WA Web, tomado del comentario).

### 1.4 Carga bajo demanda (chat antiguo o historial mas alla de lo sincronizado)

1. El cliente pide un bloque anterior a un mensaje ancla: `peerDataOperationRequestType = HISTORY_SYNC_ON_DEMAND`, con `historySyncOnDemandRequest = { chatJid, oldestMsgId, oldestMsgFromMe, onDemandMsgCount, oldestMsgTimestampMs }` (VERIFICADO: `Socket/messages-recv.ts`, `fetchMessageHistory`; `WAProto.proto`).
2. La respuesta llega como `messaging-history.set` con `syncType = ON_DEMAND` y `peerDataRequestSessionId` igual al id de la peticion (VERIFICADO: `Socket/chats.ts`, `process-message.ts`).
3. Baileys no fija `isLatest` en las respuestas ON_DEMAND (VERIFICADO: `process-message.ts`, `isLatest: ... !== ON_DEMAND ? isLatest : undefined`).
4. **Tamano de bloque:** 50 es la cifra recomendada por whatsmeow (VERIFICADO: comentario en `send.go`, `BuildHistorySyncRequest`: "The recommended number of messages to request at a time is 50"). mautrix tambien pide 50 (VERIFICADO: `backfill.go`, `fetchMessagesFromPhone`).
5. **Limite por peticion:** no hay limite documentado en el proto ni en el codigo revisado (SUPUESTO sobre el tope real del servidor).
6. **Cuando pedir mas:** mautrix pide del telefono solo si su base local no tiene mensajes anteriores al ancla. Usa como senal `Conversation.endOfHistoryTransferType == COMPLETE_BUT_MORE_MESSAGES_REMAIN_ON_PRIMARY` (VERIFICADO: `backfill.go`, `FetchMessages`). Esta opcion esta desactivada por defecto (`backwards_on_demand: false`, VERIFICADO: `example-config.yaml`).
7. **Un solo vuelo por chat:** mautrix guarda una peticion en curso por portal con caducidad de 1 hora (VERIFICADO: `backfill.go`, `startOnDemandHistorySyncRequest`, constante `onDemandHistorySyncRequestTimeout`).
8. **Cursor:** mautrix usa como cursor `timestamp:fromMe:id` del mensaje mas antiguo mostrado (VERIFICADO: `makeOnDemandAnchorCursor`).

Como lo dispara la interfaz de WA Web al hacer scroll: no verificable. SUPUESTO que es lazy-load por ventana visible, sin evidencia de codigo.

### 1.5 Marcadores de chat (`Conversation`)

Campos verificados en el proto (VERIFICADO: `WAProto.proto`, mensaje `Conversation`):

| Campo | Numero | Tipo | Uso observado |
|---|---|---|---|
| `conversationTimestamp` | 12 | uint64 | Sin uso en las implementaciones revisadas. Unidad no documentada. |
| `lastMsgTimestamp` | 5 | uint64 | mautrix lo registra como `last_message_ts`. Unidad no documentada en el proto. SUPUESTO: segundos. |
| `unreadCount` | 6 | uint32 | mautrix: `ReadUpTo` y `markRead` en `FetchMessages`. |
| `unreadMentionCount` | 18 | uint32 | Sin uso revisado. |
| `markedAsUnread` | 19 | bool | mautrix: marca manual de no leido. |
| `archived` | 16 | bool | mautrix lo registra. |
| `pinned` | 24 | uint32 | mautrix lo registra como numero, no como booleano. Significado exacto SUPUESTO (posicion u orden). |
| `muteEndTime` | 25 | uint64 | mautrix lo registra. Unidad no documentada. |
| `endOfHistoryTransfer` | 8 | bool | mautrix lo registra. |
| `endOfHistoryTransferType` | 11 | enum | Ver abajo. Es la senal mas util para "hay mas historial en el telefono". |
| `ephemeralExpiration` / `ephemeralSettingTimestamp` | 9 / 10 | uint32 / int64 | mautrix lo registra. |
| `name`, `displayName`, `username`, `pnJid`, `lidJid` | varios | string | Identidad del chat. |

Enum `Conversation.EndOfHistoryTransferType` (VERIFICADO: `WAProto.proto`):
- `0` COMPLETE_BUT_MORE_MESSAGES_REMAIN_ON_PRIMARY: el bloque esta completo pero quedan mensajes en el telefono.
- `1` COMPLETE_AND_NO_MORE_MESSAGE_REMAIN_ON_PRIMARY: no quedan mensajes.
- `2` COMPLETE_ON_DEMAND_SYNC_BUT_MORE_MSG_REMAIN_ON_PRIMARY: el bajo demanda esta completo pero quedan mensajes.

---

## 2. Campos del protocolo y unidades

| Campo | Mensaje | Numero | Tipo | Unidad / semantica | Fuente |
|---|---|---|---|---|---|
| `syncType` | `HistorySync` | 1 | enum | Ver enum | VERIFICADO (`WAProto.proto`) |
| `conversations` | `HistorySync` | 2 | repeated | Chats con mensajes | VERIFICADO |
| `chunkOrder` | `HistorySync` | 5 | uint32 | Numero de trozo dentro de la sesion. Orden no garantizado. | VERIFICADO (proto); orden: SUPUESTO |
| `progress` | `HistorySync` | 6 | uint32 | Porcentaje 0-100. 100 = fin en RECENT segun Baileys. | VERIFICADO (uso en `chats.ts`) |
| `pastParticipants` | `HistorySync` | 12 | repeated | Participantes pasados de grupos | VERIFICADO (proto) |
| `phoneNumberToLidMappings` | `HistorySync` | 15 | repeated | Mapeo PN-LID | VERIFICADO (proto, uso en `history.ts`) |
| `messages` | `Conversation` | 2 | repeated HistorySyncMsg | Mensajes, de mas reciente a mas antiguo (INFERIDO) | VERIFICADO (proto); orden: INFERIDO |
| `msgOrderId` | `HistorySyncMsg` | 2 | uint64 | Orden dentro del chat | VERIFICADO (proto); uso: no revisado |
| `lastMsgTimestamp` | `Conversation` | 5 | uint64 | No documentada en el proto | SUPUESTO: segundos |
| `conversationTimestamp` | `Conversation` | 12 | uint64 | No documentada | SUPUESTO: segundos |
| `unreadCount` | `Conversation` | 6 | uint32 | Numero de no leidos | VERIFICADO (proto, uso mautrix) |
| `pinned` | `Conversation` | 24 | uint32 | Significado no documentado | SUPUESTO |
| `archived` | `Conversation` | 16 | bool | | VERIFICADO |
| `endOfHistoryTransferType` | `Conversation` | 11 | enum | Ver arriba | VERIFICADO |
| `isLatest` | Baileys `messaging-history.set` | - | bool | Solo la primera notificacion de la credencial. No es "fin". | VERIFICADO (`process-message.ts`) |
| `peerDataRequestSessionId` | Baileys `messaging-history.set` | - | string | Id de la peticion ON_DEMAND | VERIFICADO |
| `oldestMsgTimestampMs` | `HistorySyncOnDemandRequest` | 5 | int64 | **Nombre dice ms, pero whatsmeow indica segundos.** Ver riesgo R1. | VERIFICADO (comentario en `whatsmeow/send.go`) |
| `onDemandMsgCount` | `HistorySyncOnDemandRequest` | 4 | int32 | Numero de mensajes anteriores al ancla. Recomendado 50. | VERIFICADO (whatsmeow) |
| `oldestMsgId` / `oldestMsgFromMe` / `chatJid` | `HistorySyncOnDemandRequest` | 2 / 3 / 1 | string / bool / string | Ancla | VERIFICADO |
| `timestamp` de `WebMessageInfo` (`messageTimestamp`) | mensaje | - | uint64 | Segundos | VERIFICADO (mautrix: `msg_time_seconds`; whatsmeow: `Timestamp.Unix()`) |

Enum `HistorySync.HistorySyncType` (VERIFICADO, `WAProto.proto`): 0 INITIAL_BOOTSTRAP, 1 INITIAL_STATUS_V3, 2 FULL, 3 RECENT, 4 PUSH_NAME, 5 NON_BLOCKING_DATA, 6 ON_DEMAND.

Enum `Message.HistorySyncType` (VERIFICADO, `WAProto.proto`, linea ~2620): mismos valores mas 7 NO_HISTORY y 8 MESSAGE_ACCESS_STATUS.

Otras peticiones de `PeerDataOperationRequestType` (VERIFICADO, `WAProto.proto`):
- `3` HISTORY_SYNC_ON_DEMAND (la que usamos).
- `6` FULL_HISTORY_SYNC_ON_DEMAND, con `FullHistorySyncOnDemandRequest { requestMetadata.requestId, historySyncConfig }`. No aparece en Baileys ni en whatsmeow revisados. SUPUESTO que es el "pedir todo" del telefono.
- `HistorySyncChunkRetryRequest { syncType, chunkOrder, chunkNotificationId, regenerateChunk }`. No se usa en las implementaciones revisadas. SUPUESTO: permite pedir de nuevo un trozo perdido.

---

## 3. Comparacion con nuestra implementacion

Archivos: `apps/gateway-baileys/src/history/service.ts`, `apps/gateway-baileys/src/socket.ts`, `apps/gateway-baileys/src/config.ts`.

### 3.1 `captureSync(batch)`

- Recibe `HistoryBatch` con `syncType`, `isLatest`, `chats: {id, name}`, `messages`, `peerDataRequestSessionId` (VERIFICADO: `socket.ts`, lineas 25-35 y 236-243).
- **No recibe** `chunkOrder`, `progress` ni los campos de `Conversation`. Baileys si los emite en `messaging-history.set` (VERIFICADO: `process-message.ts`). **Perdemos informacion**: `progress`, `unreadCount`, `pinned`, `archived`, `lastMsgTimestamp`, `endOfHistoryTransferType`.
- Si `isLatest` es `true` marca `sync_complete` y encola backfill de todos los chats pendientes. Como `isLatest` solo es `true` en la primera notificacion (ver 1.3), esto puede ocurrir **antes** de que llegue el resto del historial. Ver R2.
- Si no, arranca un temporizador de inactividad de `syncIdleMs` (30 s por defecto) (VERIFICADO: `service.ts`, `DEFAULT_SYNC_IDLE_MS`). Este temporizador es, en la practica, el unico criterio de fin que funciona en reinicios, porque `isLatest` queda en `false`.
- Notas: `enqueueMessage` avanza el cursor de backfill solo con mensajes que tienen timestamp (`seconds > 0`), y usa `advanceCursor` que solo baja el cursor (VERIFICADO: `store.ts`, `advanceCursor`).

### 3.2 `enqueueBackfillForPending()`

- Ordena los chats `pending` por `oldestTs` descendente (los de actividad mas reciente primero). Es coherente con la intencion de "recientes primero" (VERIFICADO: `service.ts`).
- Usa `oldestTs` como proxy de actividad. Eso depende de los mensajes que ya llegaron, no de `Conversation.lastMsgTimestamp`, que seria mas fiable (SUPUESTO).
- Chats sin cursor pasan a `complete` sin pedir nada (VERIFICADO).

### 3.3 `backfillStep(item)`

- Pide `fetchOlder(key, chat.oldestTs * 1000, blockSize)` (VERIFICADO: `service.ts`, linea ~398). **Multiplica por 1000: envia milisegundos.** Ver R1.
- `blockSize` por defecto 50, con tope 50 en `config.ts` (VERIFICADO). Coincide con la cifra de whatsmeow y mautrix.
- Espera la respuesta ON_DEMAND con `responseTimeoutMs` (60 s por defecto) (VERIFICADO).
- Criterio de fin: no llegan mensajes del chat, o el cursor no cambia (VERIFICADO). No usa `endOfHistoryTransferType`. Si la respuesta llega con mensajes que no avanzan el cursor, marca `complete` aunque el telefono tenga mas (SUPUESTO, caso raro).
- `maxMessagesPerChat` por defecto 0 (sin limite) (VERIFICADO: `config.ts`).
- Un vuelo por chat: la clave `backfill|<jid>` y el reencolado secuencial lo garantizan (VERIFICADO). Equivalente al guard de mautrix, pero sin caducidad de 1 hora.

### 3.4 Navegador (perfil de dispositivo)

- `socket.ts` no define `browser`. Baileys usa por defecto `Browsers.macOS('Chrome')` (VERIFICADO: `Defaults/index.ts`, linea 65).
- La documentacion de Baileys dice que el perfil Chrome **limita el historial** que WhatsApp devuelve en la sincronizacion inicial, y que la clave es `Browsers.macOS('Desktop')`, porque WhatsApp lo trata como cliente de escritorio "elegible para historial extendido" (VERIFICADO: `docs/concepts/socket-config.mdx`, seccion "Receiving full message history"; y `docs/advanced/history-sync.mdx`).
- `syncFullHistory` ya es `true` por defecto en Baileys y en nuestro `socket.ts` (VERIFICADO).
- **Hallazgo:** nuestro gateway usa el perfil Chrome. Es el riesgo R3.

### 3.5 Lo que tenemos bien

- Peticion de 50 mensajes por bloque, igual que whatsmeow y mautrix.
- Cola persistente, reintentos con backoff, y pausa ante 429/403 (VERIFICADO en `service.ts`).
- Idempotencia por clave natural (`chat|id|variant`).
- Tratamiento de errores de infraestructura sin consumir intentos.

---

## 4. Estrategia que reproduce el comportamiento de WA Web con las peticiones que existen

Con las peticiones que existen hoy (`messaging-history.set` y `HISTORY_SYNC_ON_DEMAND`), esta es la estrategia recomendada. Cada punto indica la fuente.

1. **Perfil de dispositivo:** cambiar a `browser: Browsers.macOS('Desktop')` en `makeWASocket` y medir cuanto historial llega en la sincronizacion inicial. (Fuente: docs de Baileys; VERIFICADO como recomendacion, efecto SUPUESTO hasta probarlo.)
2. **No usar `isLatest` como fin de sincronizacion.** Usar `progress === 100` en `RECENT` o `FULL` como fin explicito, el temporizador de inactividad (`syncIdleMs`) como respaldo, y tratar `INITIAL_BOOTSTRAP` como "primer bloque recibido" (VERIFICADO: logica de Baileys en `chats.ts`).
3. **Pasar al servicio `chunkOrder`, `progress` y los campos de `Conversation`** desde `socket.ts`. Hoy se pierden.
4. **Ordenar chats por `Conversation.lastMsgTimestamp` (o `conversationTimestamp`) descendente** para la cola de backfill, en vez de `oldestTs` derivado de mensajes parciales (SUPUESTO sobre la unidad; verificar con datos reales).
5. **Usar `endOfHistoryTransferType` como senal de "hay mas":**
   - `1` (sin mas mensajes): marcar `complete`.
   - `0` o `2`: seguir pidiendo mientras el cursor avance.
   - Esta es la misma logica que mautrix usa para `hasMore` (VERIFICADO).
6. **Unidad del cursor en segundos:** enviar `chat.oldestTs` sin multiplicar, como hacen whatsmeow y el ejemplo de Baileys (VERIFICADO). Antes de cambiar, comprobar con una cuenta de prueba que la respuesta cambia de contenido.
7. **Carga bajo demanda para la interfaz:** replicar el modelo de mautrix (`FetchMessages`): el cliente pide "dame N mensajes anteriores a este ancla". El gateway responde desde la base local. Solo si la base local no tiene mas, pide `HISTORY_SYNC_ON_DEMAND` con `count = 50`, con un vuelo por chat y caducidad de 1 hora (VERIFICADO en mautrix).
8. **Pedir de nuevo trozos perdidos** con `HistorySyncChunkRetryRequest` solo si se detectan huecos en `chunkOrder`. Sin referencia de uso; dejarlo como opcion para una segunda fase (SUPUESTO).

---

## 5. Riesgos

- **R1 (alto): unidad del cursor ON_DEMAND.** Enviamos milisegundos (`oldestTs * 1000`). El nombre del campo (`oldestMsgTimestampMs`) sugiere ms, pero whatsmeow comenta explicitamente que la unidad real es segundos, "despite the field name" (VERIFICADO). El ejemplo de Baileys pasa `msg.messageTimestamp` (segundos, VERIFICADO: `Example/example.ts`). El issue #2452 describe que con `messageTimestamp * 1000` la peticion devuelve `sessionId` y nunca llega respuesta, lo que es consistente con la hipotesis pero **no la prueba** (SUPUESTO causal). Nuestro comentario en `socket.ts` ("va en milisegundos") se basa solo en el nombre del campo.
- **R2 (alto): `isLatest` mal interpretado.** Marcamos el historial como completo en la primera notificacion. Tras reiniciar, `isLatest` queda en `false` (issue #2005 y codigo VERIFICADO). Efecto: el backfill arranca con historial parcial, o depende solo del temporizador.
- **R3 (alto): perfil Chrome.** Con `Browsers.macOS('Chrome')` WhatsApp limita el historial inicial (docs de Baileys, VERIFICADO como afirmacion documental; magnitud SUPUESTA).
- **R4 (medio): peticiones ON_DEMAND que no reciben respuesta.** Issue #2452: la peticion devuelve `sessionId` pero `messaging-history.set` nunca se emite; el reportero indica que el telefono principal estaba en linea (VERIFICADO como reporte, causa SUPUESTA). Issue #2580: en la version rc-9 y rc-12 de Baileys, una condicion en `process-message.ts` saltaba las notificaciones de historial (VERIFICADO como reporte). Hay que tratar la falta de respuesta como fallo reintentable, no como "completo".
- **R5 (medio): regresiones entre versiones de Baileys.** Los issues #2462, #2580 y #2077 describen que `messaging-history.set` deja de emitirse o pierde contactos en 7.0.0-rc. Fijar la version y probar al actualizar (VERIFICADO como reportes).
- **R6 (medio): orden no garantizado.** Baileys no ordena dentro del blob (VERIFICADO). La doc de Meta para la Cloud API (producto distinto) dice que los trozos "pueden no llegar en secuencia" (VERIFICADO en esa doc; aplicabilidad a WA Web SUPUESTA).
- **R7 (medio): marcas de tiempo corruptas.** mautrix recorta timestamps futuros porque WhatsApp los envia mal (VERIFICADO: `backfill.go`, "WhatsApp has bugs where some random messages will have timestamps decades in the future"). Nuestro `advanceCursor` solo baja el cursor, asi que un timestamp muy antiguo corrupto puede hacer que el backfill salte. Anadir un limite inferior razonable (SUPUESTO el valor).
- **R8 (medio): ventana de historial.** Un articulo de prensa (secundario) y un aviso de la ayuda oficial de WhatsApp Business hablan de "hasta un ano" de historial en dispositivos vinculados, con un problema conocido en algunos dispositivos (VERIFICADO como texto de la ayuda; cifra exacta SUPUESTA). No hay cifra oficial verificada para WA Web.
- **R9 (bajo): memoria.** La doc de Baileys avisa de que el historial completo aumenta el tiempo de arranque y la memoria (VERIFICADO). El issue #2090 documenta fuga de memoria en rc-8 (VERIFICADO como reporte).
- **R10 (bajo): medios expirados.** Ya lo manejamos (`MEDIA_EXPIRED_STATUSES`). La referencia de Mazzo describe que los archivos antiguos devuelven 410/404 (VERIFICADO como observacion del autor).

---

## 6. Resumen (maximo 25 lineas)

1. WA Web no se puede leer (la pagina publica no tiene JS util). Lo que sigue viene de Baileys, whatsmeow, mautrix y whatsapp-rust.
2. Flujo inicial: notificacion `HISTORY_SYNC_NOTIFICATION` -> blob zlib o inline -> `HistorySync` con `chunkOrder` y `progress` -> `messaging-history.set`.
3. No hay orden garantizado entre chats del blob. Dentro del chat parece ir de mas reciente a mas antiguo (inferido).
4. Fin de sincronizacion: `RECENT` con `progress === 100` (Baileys), o silencio de 120 s (paused). `isLatest` NO es fin.
5. Bajo demanda: `HISTORY_SYNC_ON_DEMAND` con 50 mensajes por bloque, ancla `oldestMsgId` + `oldestMsgTimestampMs`. La respuesta llega como `ON_DEMAND` con `peerDataRequestSessionId`.
6. mautrix pide del telefono solo cuando su base local se agota, con un vuelo por chat y caducidad de 1 hora.
7. Marcadores de chat: `lastMsgTimestamp`, `unreadCount`, `pinned`, `archived`, `muteEndTime`, `endOfHistoryTransferType`. Nosotros los descartamos todos.
8. `endOfHistoryTransferType` (0/1/2) es la senal correcta para "hay mas".
9. **R1 (alto):** enviamos el cursor en ms; whatsmeow indica segundos. Probar en una cuenta de prueba antes de cambiar.
10. **R2 (alto):** tratamos `isLatest` como fin; solo es la primera notificacion.
11. **R3 (alto):** no configuramos `Browsers.macOS('Desktop')`; con Chrome el historial inicial es menor.
12. Nuestros 50 por bloque, la cola ordenada por recencia y la idempotencia son coherentes con las referencias.
13. Estrategia: perfil Desktop, fin por `progress`, `chunkOrder` y `Conversation` al servicio, cursor en segundos, `endOfHistoryTransferType` para `hasMore`, bajo demanda lazy como mautrix.
14. Riesgos de silencio: ON_DEMAND puede no responder (#2452); tratar como reintentable.
15. Versiones de Baileys rc-7 a rc-12 tienen regresiones en `messaging-history.set` (#2462, #2580); fijar version.
16. Ventana de historial: no hay cifra oficial verificada; un aviso oficial de WhatsApp Business habla de hasta un ano.
17. Siguiente paso sugerido: experimento controlado con una cuenta de prueba: (a) cursor en s vs ms, (b) Desktop vs Chrome, (c) cuantos chats y dias llegan.

---

## 7. URLs consultadas

Codigo y proto (VERIFICADO):
- https://github.com/WhiskeySockets/Baileys/blob/master/packages/baileys/WAProto/WAProto.proto
- https://github.com/WhiskeySockets/Baileys/blob/master/packages/baileys/src/Utils/history.ts
- https://github.com/WhiskeySockets/Baileys/blob/master/packages/baileys/src/Utils/process-message.ts
- https://github.com/WhiskeySockets/Baileys/blob/master/packages/baileys/src/Socket/messages-recv.ts
- https://github.com/WhiskeySockets/Baileys/blob/master/packages/baileys/src/Socket/chats.ts
- https://github.com/WhiskeySockets/Baileys/blob/master/packages/baileys/src/Socket/socket.ts (descargado, no citado en detalle)
- https://github.com/WhiskeySockets/Baileys/blob/master/packages/baileys/src/Defaults/index.ts
- https://github.com/WhiskeySockets/Baileys/blob/master/packages/baileys/src/Utils/chat-utils.ts (descargado, no citado en detalle)
- https://github.com/WhiskeySockets/Baileys/blob/master/packages/baileys/Example/example.ts
- https://github.com/tulir/whatsmeow/blob/main/send.go
- https://github.com/tulir/whatsmeow/blob/main/message.go
- https://github.com/mautrix/whatsapp/blob/main/pkg/connector/backfill.go
- https://github.com/mautrix/whatsapp/blob/main/pkg/connector/config.go
- https://github.com/mautrix/whatsapp/blob/main/pkg/connector/example-config.yaml
- https://github.com/mautrix/whatsapp/blob/main/pkg/connector/wadb/upgrades/11-rearm-leftover-history-sync-backfill.sql

Documentacion (VERIFICADO como afirmacion documental):
- https://github.com/WhiskeySockets/Baileys/blob/master/docs/advanced/history-sync.mdx
- https://github.com/WhiskeySockets/Baileys/blob/master/docs/concepts/events.mdx
- https://github.com/WhiskeySockets/Baileys/blob/master/docs/concepts/socket-config.mdx
- https://github.com/WhiskeySockets/Baileys/blob/master/docs/messaging/chat-management.mdx (descargado; solo confirma que `fetchMessageHistory` devuelve el resultado por evento)
- https://github.com/WhiskeySockets/Baileys/blob/master/docs/faq.mdx
- https://pkg.go.dev/go.mau.fi/whatsmeow
- https://docs.mau.fi/bridges/go/whatsapp/ (pagina de inicio; no contiene detalles de backfill)
- https://docs.rs/whatsapp-rust (indice; sin detalles de historial)
- https://docs.rs/crate/whatsapp-rust/latest/source/src/history_sync.rs (admision y recibos; sin ordenacion)
- https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/reference/history/ (producto Cloud API, distinto de WA Web)

Issues y reportes:
- https://github.com/WhiskeySockets/Baileys/issues/2452
- https://github.com/WhiskeySockets/Baileys/issues/2580
- https://github.com/WhiskeySockets/Baileys/issues/2005
- https://github.com/WhiskeySockets/Baileys/issues/1934
- https://github.com/WhiskeySockets/Baileys/issues/2218
- https://github.com/WhiskeySockets/Baileys/issues/2462
- https://github.com/WhiskeySockets/Baileys/issues/2077
- https://github.com/WhiskeySockets/Baileys/issues/2090

Articulos y ayuda:
- https://mazzo.li/posts/whatsapp-backup.html
- https://github.com/sigalor/whatsapp-web-reveng (README; no documenta historial)
- https://faq.whatsapp.com/647349420360876 (ayuda: aviso de problema conocido con historial en dispositivos vinculados)
- https://www.techradar.com/computing/software/whatsapp-just-made-transferring-chat-history-so-easy-but-there-may-be-one-big-limit (truncado; sin detalles)
- https://web.whatsapp.com/ (pagina de navegador no soportado)
- https://faq.whatsapp.com/ (ayuda general; sin articulo util)

Intentadas sin contenido (404 o rutas incorrectas):
- https://raw.githubusercontent.com/WhiskeySockets/Baileys/master/... (rutas sin `packages/baileys/`)
- https://github.com/mautrix/whatsapp/blob/main/historysync.go (aparece en busqueda, no existe en `main`)
- https://github.com/tulir/whatsmeow/blob/main/historysync.go (no existe en `main`)
