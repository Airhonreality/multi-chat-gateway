# Investigación: historial de WhatsApp en Baileys (2026-12-06)

Solo lectura. No se ha modificado el código del repositorio ni se han hecho commits.

**Versiones analizadas**
- Instalada en el proyecto: `@whiskeysockets/baileys@6.17.16` (ruta pnpm en `node_modules/.pnpm/@whiskeysockets+baileys@6.17.16_eslint@10.14.0_jiti@2.7.0__typescript@5.9.3/node_modules/@whiskeysockets/baileys/lib`). Nota: `apps/gateway-baileys/package.json` declara `^6.7.0`.
- Referencia actual: tag `v7.1.0` (publicado el 2026-12-05), leído con `gh api` desde `packages/baileys/src/...` del repo WhiskeySockets/Baileys.

**Etiquetas**
- **VERIFICADO**: código fuente (instalado o del tag), archivo `.proto`, o documentación del propio repo en el tag.
- **SUPUESTO**: issues, PRs, comentarios de usuarios, forks y fuentes de terceros. Un comentario de un mantenedor se cita como dato del issue, no como prueba de comportamiento del servidor de WhatsApp.

**Nota de entorno**: durante la investigación el volumen que aloja `/tmp` se quedó sin espacio. Las lecturas ya obtenidas se usaron tal cual. No se ha borrado nada.

---

## 1. Mapa del flujo de historial en 6.17.16 (VERIFICADO)

Ruta base: `lib/` del paquete instalado.

| Paso | Qué ocurre | Archivo:línea |
|---|---|---|
| 1. Petición on-demand | `fetchMessageHistory(count, oldestMsgKey, oldestMsgTimestamp)` exige `creds.me.id`, construye `historySyncOnDemandRequest` y `peerDataOperationRequestType = HISTORY_SYNC_ON_DEMAND`. Devuelve el id del relay. **No espera respuesta ni tiene timeout propio.** | `Socket/messages-recv.js:689-704` |
| 2. Envío PDO | Envuelve el PDO en `protocolMessage` tipo `PEER_DATA_OPERATION_REQUEST_MESSAGE`, lo relaya a `meJid` con `category: 'peer'` y `push_priority: 'high_force'`. No añade `privacy_sensitive` ni `<meta appdata>`. | `Socket/messages-send.js:205-227` (atributos en 220-222) |
| 3. Recepción de la respuesta | La respuesta del teléfono llega como `protocolMessage` tipo `HISTORY_SYNC_NOTIFICATION`. | `Utils/process-message.js:130` |
| 4. Filtro de procesado | `shouldProcessHistoryMsg` exige `shouldSyncHistoryMessage(historyMsg)` **y** que `syncType` esté en `PROCESSABLE_HISTORY_TYPES`. Si no se cumple, la notificación se ignora sin error. | `Socket/chats.js:722-725` (invocado desde `upsertMessage`, 708) |
| 5. Defaults | `PROCESSABLE_HISTORY_TYPES` = INITIAL_BOOTSTRAP, PUSH_NAME, RECENT, FULL, ON_DEMAND. **No incluye NON_BLOCKING_DATA ni INITIAL_STATUS_V3.** `syncFullHistory: false`. `shouldSyncHistoryMessage: () => true`. | `Defaults/index.js:27-33`, `:50`, `:52` |
| 6. Descarga y parseo | `downloadHistory`: descarga `md-msg-hist`, inflate, decode `HistorySync`. | `Utils/history.js:13-24` |
| 7. Mapeo por tipo | `processHistoryMessage`: `switch(syncType)`. ON_DEMAND se trata junto a INITIAL_BOOTSTRAP/RECENT/FULL (case en 35). PUSH_NAME tiene su propio case (68-72). NON_BLOCKING_DATA e INITIAL_STATUS_V3 no tienen case: salen vacíos. | `Utils/history.js:26-81` |
| 8. Procesado de la notificación | Si `syncType !== ON_DEMAND` se añade a `processedHistoryMessages`. Luego `downloadAndProcessHistorySyncNotification` y `ev.emit('messaging-history.set', {...data, isLatest, peerDataRequestSessionId})`. Para ON_DEMAND `isLatest` es `undefined`. | `Utils/process-message.js:141-155` |
| 9. Buffer de eventos | `messaging-history.set` se acumula en el buffer y se consolida en un solo evento, con `peerDataRequestSessionId` incluido. | `Utils/event-buffer.js:146`, `:446-453` |
| 10. Respuesta PDO genérica | El manejador de `PEER_DATA_OPERATION_REQUEST_RESPONSE_MESSAGE` solo implementa placeholder resend. Hay un TODO explícito: `TODO: IMPLEMENT HISTORY SYNC ETC`. | `Utils/process-message.js:197-199` |
| 11. Correlación | Baileys **no** correlaciona la petición con la respuesta. La app debe emparejar por `peerDataRequestSessionId` del evento. | consecuencia de 1 y 8 |

**Cómo llega la petición en el proyecto** (VERIFICADO en código del repo):
- `apps/gateway-baileys/src/socket.ts:107-110`: `fetchOlder(oldestKey, oldestTsMs, count)` llama directamente a `sock.fetchMessageHistory(count, oldestKey, oldestTsMs)`.
- `apps/gateway-baileys/src/history/service.ts:398`: `fetchOlder(key, chat.oldestTs * 1000, blockSize)`. El proyecto envía **milisegundos**.
- `apps/gateway-baileys/src/history/mapper.ts:67-68`: `messageSeconds` devuelve `toNumber(messageTimestamp)`, es decir, **segundos**. La conversión a ms ocurre en `service.ts:398`.
- `apps/gateway-baileys/src/history/service.ts:~405-412`: la respuesta se filtra con `m.key.remoteJid === chatJid`. Si `chatJid` es `@lid` y la respuesta trae `@s.whatsapp.net`, la lista queda vacía y el chat se marca como `complete` (`own.length === 0`). Esto es una hipótesis, ver sección 6.
- `apps/gateway-baileys/src/history/service.ts:~430`: `awaitOnDemand` rechaza con timeout tras `config.responseTimeoutMs`.
- `apps/gateway-baileys/src/socket.ts:235-245`: reenvía `messaging-history.set` al servicio con `peerDataRequestSessionId`.

**Sincronización inicial** (VERIFICADO):
- `Utils/validate-connection.js:36-40`: si `syncFullHistory` está activo y el navegador es Mac OS o Windows, el `webSubPlatform` cambia a DARWIN o WIN32. Por defecto (`Browsers.ubuntu('Chrome')`, `Defaults/index.js:36`) se usa WEB_BROWSER.
- `Utils/validate-connection.js:75`: `requireFullSync: config.syncFullHistory` en el registro del companion.
- El perfil `browser` que usa el proyecto en `socket.ts` no se ha verificado en este informe. Es un punto pendiente.

**Mapeo LID↔PN en 6.17.16** (VERIFICADO):
- No hay almacén persistente de mapeos. `grep` de `lidMapping` y `LIDMapping` en `lib/` no devuelve nada.
- Solo se usa `meLid` para decidir `fromMe` en `Utils/decode-wa-message.js:29-55` y `:120`.
- `WABinary/jid-utils.js:40`: `isLidUser` solo comprueba el sufijo `@lid`.

---

## 2. Parámetros de la petición y unidades

| Campo (`PeerDataOperationRequestMessage.HistorySyncOnDemandRequest`) | Tipo | Unidad | Evidencia |
|---|---|---|---|
| `chatJid` | string | JID del chat | `WAProto/WAProto.proto:1776` (VERIFICADO) |
| `oldestMsgId` | string | id del mensaje más antiguo conocido | `WAProto.proto:1777` (VERIFICADO) |
| `oldestMsgFromMe` | bool | — | `WAProto.proto:1778` (VERIFICADO) |
| `onDemandMsgCount` | int32 | número de mensajes pedidos | `WAProto.proto:1779` (VERIFICADO). Docs 7.1: "max: 50 per query" (`docs/messaging/chat-management.mdx:134`). |
| `oldestMsgTimestampMs` | int64 | **nombre dice ms; ver evidencia abajo** | `WAProto.proto:1780` |
| `accountLid` | string | JID LID de la cuenta | solo en el proto de 7.x (`docs/proto-reference/.../IHistorySyncOnDemandRequest.mdx`). **No está en 6.17.16** y **7.1.0 no lo rellena** (`messages-recv.ts:234-243`). |
| `peerDataRequestSessionId` (respuesta) | string | id de la petición | `WAProto.proto:1463`. Docs del proyecto y un comentario de usuario indican que coincide con el id devuelto por `fetchMessageHistory` (SUPUESTO). |
| `oldestMsgInChunkTimestampSec` (respuesta) | int64 | **segundos** (por nombre del campo) | `WAProto.proto:1461` (VERIFICADO por nombre) |
| `messageTimestamp` de `WebMessageInfo` | uint64 | **segundos** | uso en el proyecto (`mapper.ts:67-68`) y en `Utils/process-message.js:~120-140` (`toNumber(message.messageTimestamp)`). |

**Evidencia contradictoria sobre las unidades de `oldestMsgTimestampMs`** (no resuelta):

| Fuente | Qué afirma | Tipo |
|---|---|---|
| Nombre del campo en `WAProto.proto:1780` | ms | VERIFICADO (nombre) |
| `whatsapp-rust` 0.6.0, `pdo.rs` (docs.rs) | `oldest_msg_timestamp_ms` en **ms** | SUPUESTO (cliente Rust de terceros) |
| `docs/messaging/chat-management.mdx:133-137` (7.1.0) | pasa `msg.messageTimestamp` **directamente** (segundos) | VERIFICADO en docs del repo, pero contradice el nombre del campo |
| WhiskeySockets issue #2452 y PR #2616 | el ejemplo pasaba segundos; #2616 lo corrige a ms y dice que "el log muestra ms" | VERIFICADO en el repo (#2616 cerrado), sin prueba contra el servidor |
| innovatorssoft/Baileys PR #101 y WhiskeySockets PR #2853 | "el servidor espera segundos de 10 dígitos"; ms provoca fallo o 479 | SUPUESTO (PRs abiertos de terceros, sin revisión de mantenedor) |
| WhiskeySockets PR #2853 | normaliza automáticamente `ts > 1e11` a segundos | SUPUESTO (PR abierto, no fusionado) |

Conclusión: el proyecto envía ms (`service.ts:398`), que es lo que dice el nombre del campo. Las PRs de terceros afirman lo contrario. **Esta es la primera hipótesis a comprobar** (sección 6, H1).

**Otros tiempos y límites** (VERIFICADO):
- `defaultQueryTimeoutMs = 60000` ms (`Defaults/index.js:43`). Aplica a `query()` (`Socket/socket.js:113-141`), **no** a `fetchMessageHistory`.
- `keepAliveIntervalMs = 30000` ms (`Defaults/index.js:39`).
- `HISTORY_SYNC_PAUSED_TIMEOUT_MS = 120000` ms (7.1.0, `src/Defaults/index.ts:140`).

---

## 3. Qué cambia entre versiones

### 3.1 Línea de tiempo (de GitHub Releases)

| Versión | Fecha | Relevancia |
|---|---|---|
| 6.7.21 | 2025-11-06 | — |
| 7.0.0-rc.6 | 2025-10-19 | #2005: `isLatest` nunca vuelve a ser `true` |
| 7.0.0-rc.7 / rc.8 / rc.9 | 2025-11-19 / 2025-11-19 / 2025-11-21 | rc.9 aparece en reportes de #2580 |
| 7.0.0-rc.10 .. rc.12 | mayo 2026 | rc.12: regresión de gating en `process-message` que descarta history sets (#2580) |
| 7.0.0-rc.13 | 2026-05-21 | fix del gating (comentario del mantenedor en #2580) |
| 7.0.0-rc.14 | 2026-07-29 | — |
| 7.0.0 | 2026-12-01 | release estable |
| 7.0.1 / 7.0.2 | 2026-12-03 / 2026-12-04 | 7.0.2: "un error en un handler de stanza ya no corta el socket" |
| 7.1.0 | 2026-12-05 | "Baileys is back", nuevo core Rust para Signal y reestructuración en monorepo |

Fuente: `gh release list --repo WhiskeySockets/Baileys`.

### 3.2 Cambios verificados en código: 6.17.16 frente a 7.1.0

| Aspecto | 6.17.16 | 7.1.0 (tag v7.1.0) |
|---|---|---|
| `syncFullHistory` por defecto | `false` (`Defaults/index.js:50`) | `true` (`src/Defaults/index.ts:78`) |
| `shouldSyncHistoryMessage` por defecto | `() => true` (`Defaults/index.js:52`) | excluye solo FULL (`src/Defaults/index.ts:80-82`) |
| `PROCESSABLE_HISTORY_TYPES` | sin NON_BLOCKING_DATA | añade NON_BLOCKING_DATA (`src/Defaults/index.ts:46-52`) |
| PDO de historial: atributos del nodo | `category: peer`, `push_priority: high_force` | igual, más `<meta appdata="default"/>` (`src/Socket/messages-send.ts:492-497`). **Sin `privacy_sensitive`** (send, 486-498). |
| Descarte de notificaciones "propias" | ninguno | `SELF_ONLY_TYPES` descarta `HISTORY_SYNC_NOTIFICATION` y `PEER_DATA_OPERATION_REQUEST_RESPONSE_MESSAGE` si no son `fromMe` (`src/Utils/process-message.ts:532-549`) |
| Máquina de estados de sync | no existe | `AwaitingInitialSync` / `Syncing` / `Online`, con buffer de eventos (`src/Socket/chats.ts:1146-1200`, `1315-1335`) |
| Mapeo LID↔PN | solo `meLid` | `LIDMappingStore` con caché LRU y TTL de 7 días (`src/Signal/lid-mapping.ts:6-9`). Llegan `lidPnMappings` desde history (`src/Utils/process-message.ts`, `storeLIDPNMappings`). |
| Campo `accountLid` en la petición | no existe en el proto | existe en el proto, **no se rellena** en `fetchMessageHistory` (`src/Socket/messages-recv.ts:234-243`) |
| Ejemplo de `fetchMessageHistory` en docs | — | pasa `messageTimestamp` sin convertir (`docs/messaging/chat-management.mdx:133-137`) |

Conclusión: en 7.1.0 **no** hay normalización de timestamp ni `privacy_sensitive` en el código fusionado. Esos dos cambios siguen solo en PRs abiertos (#2853 y #101 del fork).

### 3.3 Qué no cambia
- `fetchMessageHistory` sigue sin esperar respuesta en 7.1.0 (`src/Socket/messages-recv.ts:225-246`).
- `isLatest` sigue calculándose con `processedHistoryMessages` (issue #2005 sigue abierto).

---

## 4. Problemas documentados y estado

| # | Título | Estado | Qué aporta | URL |
|---|---|---|---|---|
| 2452 | fetchMessageHistory: petición on-demand aceptada, sin respuesta | **Cerrado** (motivo no verificado) | 11 comentarios. Traza de un usuario: `ack class=message` y `receipt type=peer_msg` del primario, y luego silencio. Un usuario (zomars) dice que sigue fallando en rc.13. Otro usuario (CSFelix) dice que funciona en rc.13 y explica que el historial on-demand llega en trozos, como en WA Web. Sin resolución clara entre ambos. | https://github.com/WhiskeySockets/Baileys/issues/2452 |
| 2616 | Ejemplo: convertir messageTimestamp a ms | Cerrado | Afirma que el log muestra ms. Dice explícitamente que no resuelve #2452. | https://github.com/WhiskeySockets/Baileys/pull/2616 |
| 2580 | `messaging-history.set` no se dispara (INITIAL_BOOTSTRAP, RECENT, ON_DEMAND) | Cerrado, "fixed in rc-13" | Regresión de gating en rc.12. El mantenedor indica el commit `5ddc231`. | https://github.com/WhiskeySockets/Baileys/issues/2580 |
| 1934 | ON_DEMAND no devuelve callback cuando `shouldSyncHistoryMessage` es false | Cerrado | Caso de configuración: con el filtro desactivado no hay respuesta. | https://github.com/WhiskeySockets/Baileys/issues/1934 |
| 2005 | `isLatest` nunca cambia tras el primer evento | **Abierto** | `processedHistoryMessages` nunca se limpia. | https://github.com/WhiskeySockets/Baileys/issues/2005 |
| 2853 | fix(sync): silent drop en fetchMessageHistory; `privacy_sensitive` y normalización de timestamp | **Abierto** (PR) | Afirma que el servidor exige `privacy_sensitive` y que ms provoca 479 o rechazo. Sin revisión de mantenedor visible. | https://github.com/WhiskeySockets/Baileys/pull/2853 |
| 101 (fork) | fix(sync): error 479 en fetchMessageHistory; tctoken y privacy_sensitive | **Abierto** (PR del fork innovatorssoft) | Afirma `<tctoken>` en stanzas peer causa 479. **En 6.17.16 no hay código de tctoken en `messages-send.js`** (grep sin resultados), así que la afirmación no aplica a la versión instalada. | https://github.com/innovatorssoft/Baileys/pull/101 |
| 2383 | Pasar `phoneNumberToLidMappings` del history sync | Cerrado (implementado después en 7.x) | En 7.1.0 existe `lidPnMappings`. | https://github.com/WhiskeySockets/Baileys/pull/2383 |
| 2426 | `pastParticipants` en history sync | Fusionado | — | https://github.com/WhiskeySockets/Baileys/pull/2426 |
| 2263 | `lid-mapping.update` nunca se dispara | **Abierto** | Con LID, obliga a mapear por cuenta. | https://github.com/WhiskeySockets/Baileys/issues/2263 |
| 1768 | Issue paraguas de problemas con LID | **Abierto** (P1, severidad alta) | Sin mención a history sync. | https://github.com/WhiskeySockets/Baileys/issues/1768 |
| 2551 | Cómo resolver @lid a JID de teléfono en messaging-history.set | Discusión | Relacionado con H3. | https://github.com/WhiskeySockets/Baileys/discussions/2551 |
| 2083 | Métodos internos `loadMessages` y `requestMessageHistorySync` desaparecen | Estado no verificado | Confirma que los métodos antiguos fueron eliminados. | https://github.com/WhiskeySockets/Baileys/issues/2083 |
| — | Evolution API PR #2663: resolver @lid a JID de teléfono | **Abierto** | Afirma que las claves de history sync no traen `remoteJidAlt` ni `addressingMode`. Recomienda no reescribir `key` antes de `fetchMessageHistory`. | https://github.com/evolution-foundation/evolution-api/pull/2663 |
| 2979 | release: 7.1.0 | Fusionado | Descripción de la release. | https://github.com/WhiskeySockets/Baileys/pull/2979 |

---

## 5. Errores: 408, 479, 503 y timeouts

| Código | Significado en Baileys 6.17.16 | Evidencia | Estado |
|---|---|---|---|
| **408** | `DisconnectReason.connectionLost` y `timedOut` (mismo valor). Se asigna a: (a) `promiseTimeout` ("Timed Out"), usado por `query()`; (b) errores con código `E*` o mensaje "timed out". Lo usa el proyecto en `rate-guard.ts` para **no** contar como límite. | `Types/index.js:32-34`, `Utils/generics.js:171`, `:392` | VERIFICADO |
| **428** | `connectionClosed` | `Types/index.js:31` | VERIFICADO |
| **440** | `connectionReplaced` (conflicto de stream) | `Types/index.js:33`, `Utils/generics.js:330` | VERIFICADO |
| **500** | `badSession`. Un `stream:error` sin atributo `code` y sin razón conocida cae aquí. | `Utils/generics.js:336-349` (`statusCode = code \|\| CODE_MAP[reason] \|\| badSession`) | VERIFICADO. El proyecto ya lo trata como transitorio hasta 3 seguidos (`socket.ts:210-216`). |
| **515** | `restartRequired` | `Types/index.js:37`, `Utils/generics.js:340` | VERIFICADO |
| **401** | `loggedOut` | `Types/index.js:35` | VERIFICADO |
| **403** | `forbidden`. Los 403 de la carga de historial cuentan como señal de límite en el proyecto. | `Types/index.js:39`, `rate-guard.ts` | VERIFICADO (código); el significado en WhatsApp es SUPUESTO |
| **503** | `unavailableService`. No hay ningún uso en `socket.js`, `generics.js` ni `messages-send.js`. | `Types/index.js:40` | VERIFICADO (definido, no usado en la ruta de historial) |
| **479** | **No existe en el código de Baileys.** `getErrorCodeFromStreamError` usa el atributo `code` del servidor. Solo aparece en PRs de terceros: innovatorssoft #101 y #2853 lo describen como `smax-invalid`. | `Utils/generics.js:336-349` | SUPUESTO |
| **Timeout de respuesta** | `fetchMessageHistory` no tiene timeout propio. La espera la hace la app (en el proyecto, `awaitOnDemand`, `responseTimeoutMs`). El `query()` por defecto espera 60 s, pero **no se usa** para historial. | `Socket/messages-recv.js:689-704`, `Defaults/index.js:43` | VERIFICADO |

**Mensaje de estado de la petición**: `relayMessage` confirma el envío (ack `class=message`). Eso no prueba que el teléfono haya procesado la petición. El reporte de #2452 muestra `receipt type=peer_msg` del primario, lo que indica que llegó al teléfono, pero no que respondiera.

---

## 6. Hipótesis verificables para ON_DEMAND sin respuesta

Cada hipótesis tiene su forma de comprobarla. Ninguna se ha ejecutado durante esta investigación. El estado indica qué grado de evidencia hay hoy.

**H1. Unidad incorrecta de `oldestMsgTimestampMs`** (el proyecto envía ms; PRs de terceros dicen que el servidor quiere segundos).
- Evidencia: `service.ts:398`; #2616; #101 y #2853 (SUPUESTO). Estado: **no resuelta**.
- Cómo comprobarla: en un chat de prueba con historial antiguo, lanzar `fetchMessageHistory` tres veces con el mismo `oldestMsgKey`: (a) ms, (b) segundos, (c) segundos con `Long`. Registrar el `peerDataRequestSessionId` y si llega `messaging-history.set` con `syncType 6`. Comparar la tasa de respuesta.

**H2. Falta el atributo `privacy_sensitive` o el nodo `<meta appdata="default"/>`** en la PDO.
- Evidencia: 6.17.16 no los envía (`messages-send.js:217-222`). 7.1.0 envía `<meta appdata>` pero no `privacy_sensitive` (`messages-send.ts:486-498`). PR #2853 dice que `privacy_sensitive` es obligatorio (SUPUESTO). Estado: **no comprobado**.
- Cómo comprobarla: en una copia de trabajo (no en el repo), parchear `sendPeerDataOperationMessage` para añadir `privacy_sensitive: '1'` y `<meta appdata="default"/>` solo para `HISTORY_SYNC_ON_DEMAND`. Repetir la prueba de H1 y comparar.

**H3. `chatJid` es `@lid` y la respuesta llega con `@s.whatsapp.net`** (o al revés). El filtro `m.key.remoteJid === chatJid` deja la lista vacía y el proyecto marca el chat como `complete`.
- Evidencia: `service.ts:~405-412`; Evolution #2663 indica que el history sync no trae `remoteJidAlt`. `whatsapp-rust` 0.6.0 envía el `chat_jid` sin resolver a LID (SUPUESTO). Estado: **plausible, no comprobado**.
- Cómo comprobarla: registrar `remoteJid` del mensaje que se usa como clave y el `remoteJid` de cada mensaje de la respuesta. Si el proyecto recibe mensajes en `messaging-history.set` pero `own.length === 0`, la causa es el filtro, no la falta de respuesta.

**H4. Llega la respuesta pero se descarta antes de `messaging-history.set`.**
- En 6.17.16 el descarte ocurre en `chats.js:723-725`: sólo se descarta si `shouldSyncHistoryMessage` devuelve false o si `syncType` no está en la lista. Con los defaults del proyecto no debería pasar, pero conviene comprobar que el proyecto no pasa `shouldSyncHistoryMessage` personalizado.
- En 7.1.0 hay un descarte adicional: `SELF_ONLY_TYPES` (`process-message.ts:532-549`), que descarta la notificación si `fromMe` es falso. Si el teléfono envía la respuesta con una clave que no marca `fromMe`, se pierde.
- Cómo comprobarla: loguear en `process-message` (o un `ev.on('messages.upsert')` de depuración) todas las notificaciones `HISTORY_SYNC_NOTIFICATION` con su `key.fromMe`, `syncType` y `peerDataRequestSessionId`, y comparar con lo que llega a `messaging-history.set`.

**H5. Falta `participant` en la clave de grupo.** El proto de la petición no tiene campo `participant` (`WAProto.proto:1775-1781`). En grupos, la clave de `fetchOlder` contiene `participant`, pero la petición no lo envía.
- Cómo comprobarla: probar `fetchMessageHistory` en un grupo y en un chat 1:1 con el mismo cursor. Si solo falla el grupo, el problema es el campo.

**H6. Rechazo silencioso del servidor** (sin error en el stanza). Consistente con #2452: ack OK, `peer_msg` OK, sin respuesta.
- Evidencia: sección 5. Estado: **consistente con el reporte**, pero sin causa identificada.
- Cómo comprobarla: capturar el stanza completo con el logger de Baileys en `trace` y verificar el atributo `error` del `ack` de respuesta (`messages-recv.js:37-50`). Un `ack` con `error` indica rechazo explícito.

**H7. Límite de historial del teléfono o de WA Web.** #2452 (comentario de CSFelix) indica que WA Web no pide todo el historial de una vez y que el teléfono puede pedir revisar el móvil para mensajes antiguos (SUPUESTO).
- Cómo comprobarla: pedir un chat cuyo mensaje más antiguo sea reciente (menos de 30 días). Si responde, el límite es de antigüedad.

**H8. Estado del teléfono o de la sesión.** El primario debe estar online o tener la app abierta, según el reporte de #2452 (SUPUESTO).
- Cómo comprobarla: repetir la petición con el teléfono en primer plano y en segundo plano, registrando la hora de cada petición y la de cada `messaging-history.set`.

**H9. Versión 6.17.16 frente a 7.x.** La versión instalada no tiene la corrección de gating de rc.13 ni la de la máquina de estados de 7.x. Si el fallo es de versión, subir a 7.1.0 podría cambiar el resultado.
- Cómo comprobarla: en una rama de prueba, actualizar a 7.1.0 y repetir H1. No se ha probado todavía.

---

## 7. Resumen

- Baileys 6.17.16 envía la petición ON_DEMAND con `category: peer`, `push_priority: high_force` y sin `privacy_sensitive` (VERIFICADO).
- La respuesta llega como `HISTORY_SYNC_NOTIFICATION` y se emite como `messaging-history.set` con `peerDataRequestSessionId` (VERIFICADO).
- `fetchMessageHistory` no espera respuesta ni tiene timeout: el fallo silencioso lo tiene que detectar la app (VERIFICADO).
- Unidad de `oldestMsgTimestampMs`: el nombre dice ms, el proyecto envía ms, y hay PRs abiertos de terceros que afirman segundos. **No resuelto** (VERIFICADO el conflicto; SUPUESTO la afirmación de segundos).
- El proyecto filtra la respuesta por `remoteJid === chatJid`. Si hay LID de por medio, puede marcar `complete` con datos presentes (VERIFICADO el código; SUPUESTO que ocurra).
- 7.1.0 añade `<meta appdata>` y `accountLid` en el proto, pero no `privacy_sensitive` ni normalización de timestamp (VERIFICADO).
- 7.1.0 descarta notificaciones de historial no `fromMe` (VERIFICADO); en 6.17.16 no existe ese filtro.
- Issue #2452 está cerrado, con reportes contradictorios sobre rc13 (VERIFICADO el texto; el motivo de cierre no se ha verificado).
- Los PRs #2853 (WhiskeySockets) y #101 (fork) siguen abiertos. Sin revisión de mantenedor visible.
- El código 479 no existe en Baileys. Solo aparece en PRs de terceros (SUPUESTO).
- 408 es `timedOut` y `connectionLost`, con mismo valor (VERIFICADO).
- 503 está definido pero no se usa en la ruta de historial (VERIFICADO).
- 500 viene de un `stream:error` sin código (VERIFICADO).
- LID: 6.17.16 no tiene almacén de mapeos. 7.1.0 sí, con TTL de 7 días (VERIFICADO).
- Evolution API PR #2663 documenta que las claves de history sync no traen `remoteJidAlt` ni `addressingMode` (SUPUESTO).
- Hipótesis prioritarias: H1 (unidad), H2 (atributos), H3 (LID en el filtro).
- Orden de prueba recomendado: H3 con logs (no cambia código), después H1 y H2 en una copia de trabajo.
- Pendiente: verificar el perfil `browser` de `socket.ts` y el valor de `responseTimeoutMs`.
- Recomendación: no tomar como verdad el ejemplo de `chat-management.mdx`, que pasa segundos.
- Esta investigación no ha probado nada contra el servidor de WhatsApp. Todas las conclusiones sobre comportamiento del servidor son hipótesis.

---

## 8. URLs consultadas

Fuentes primarias (VERIFICADO):
1. https://github.com/WhiskeySockets/Baileys/issues/2452 : petición ON_DEMAND sin respuesta, cerrado, 11 comentarios.
2. https://github.com/WhiskeySockets/Baileys/issues/2580 : regresión del gating de history sync en rc.12, cerrado en rc.13.
3. https://github.com/WhiskeySockets/Baileys/issues/1934 : ON_DEMAND con shouldSyncHistoryMessage en false, cerrado.
4. https://github.com/WhiskeySockets/Baileys/issues/2005 : isLatest nunca cambia, abierto.
5. https://github.com/WhiskeySockets/Baileys/issues/2263 : lid-mapping.update nunca se dispara, abierto.
6. https://github.com/WhiskeySockets/Baileys/issues/1768 : issue paraguas de LID, abierto.
7. https://github.com/WhiskeySockets/Baileys/issues/2083 : métodos antiguos de historial eliminados.
8. https://github.com/WhiskeySockets/Baileys/discussions/2551 : resolver @lid en messaging-history.set.
9. https://github.com/WhiskeySockets/Baileys/pull/2616 : ejemplo de timestamp en ms, cerrado.
10. https://github.com/WhiskeySockets/Baileys/pull/2853 : privacy_sensitive y normalización de timestamp, abierto.
11. https://github.com/WhiskeySockets/Baileys/pull/2383 : phoneNumberToLidMappings, cerrado.
12. https://github.com/WhiskeySockets/Baileys/pull/2426 : pastParticipants, fusionado.
13. https://github.com/WhiskeySockets/Baileys/pull/2979 : release 7.1.0, fusionado.
14. https://github.com/WhiskeySockets/Baileys/releases/tag/v7.1.0 : release 7.1.0 (2026-12-05).
15. https://github.com/WhiskeySockets/Baileys/releases/tag/v7.0.2 : cambios en handlers de stanza.
16. https://github.com/WhiskeySockets/Baileys/blob/v7.1.0/docs/advanced/history-sync.mdx : documentación de history sync.
17. https://github.com/WhiskeySockets/Baileys/blob/v7.1.0/docs/messaging/chat-management.mdx : ejemplo de fetchMessageHistory (pasa segundos).
18. https://github.com/WhiskeySockets/Baileys/blob/v7.1.0/docs/concepts/events.mdx : messaging-history.set.
19. https://github.com/WhiskeySockets/Baileys/blob/v7.1.0/docs/api-reference/functions/makeWASocket.mdx : firma de fetchMessageHistory.
20. https://github.com/WhiskeySockets/Baileys/blob/v7.1.0/docs/proto-reference/Message/PeerDataOperationRequestMessage/interfaces/IHistorySyncOnDemandRequest.mdx : campo accountLid.
21. https://github.com/WhiskeySockets/Baileys/blob/v7.1.0/packages/baileys/src/Socket/messages-recv.ts : fetchMessageHistory en 7.1.0.
22. https://github.com/WhiskeySockets/Baileys/blob/v7.1.0/packages/baileys/src/Socket/messages-send.ts : PDO en 7.1.0 (meta appdata, sin privacy_sensitive).
23. https://github.com/WhiskeySockets/Baileys/blob/v7.1.0/packages/baileys/src/Utils/process-message.ts : SELF_ONLY_TYPES y lidPnMappings.
24. https://github.com/WhiskeySockets/Baileys/blob/v7.1.0/packages/baileys/src/Socket/chats.ts : máquina de estados de sync.
25. https://github.com/WhiskeySockets/Baileys/blob/v7.1.0/packages/baileys/src/Defaults/index.ts : defaults de 7.1.0.
26. https://github.com/WhiskeySockets/Baileys/blob/v7.1.0/packages/baileys/src/Utils/history.ts : processHistoryMessage en 7.1.0.
27. https://github.com/WhiskeySockets/Baileys/blob/v7.1.0/packages/baileys/src/Signal/lid-mapping.ts : LIDMappingStore con TTL.

Fuentes de terceros y forks (SUPUESTO):
28. https://github.com/innovatorssoft/Baileys/pull/101 : fork con 479, tctoken y timestamp en segundos, abierto.
29. https://github.com/evolution-foundation/evolution-api/pull/2663 : resolver @lid en history sync, abierto.
30. https://docs.rs/crate/whatsapp-rust/0.6.0/source/src/pdo.rs : cliente Rust con PDO de historial en ms.

Local (VERIFICADO, rutas absolutas):
- `/home/airhon/Proyectos/multi_chat_gateway/node_modules/.pnpm/@whiskeysockets+baileys@6.17.16_eslint@10.14.0_jiti@2.7.0__typescript@5.9.3/node_modules/@whiskeysockets/baileys/lib/Socket/messages-recv.js`
- `.../lib/Socket/messages-send.js`
- `.../lib/Socket/chats.js`
- `.../lib/Utils/process-message.js`
- `.../lib/Utils/history.js`
- `.../lib/Utils/event-buffer.js`
- `.../lib/Utils/generics.js`
- `.../lib/Types/index.js`
- `.../lib/Defaults/index.js`
- `.../lib/Utils/validate-connection.js`
- `.../WAProto/WAProto.proto`
- `/home/airhon/Proyectos/multi_chat_gateway/apps/gateway-baileys/src/socket.ts`
- `/home/airhon/Proyectos/multi_chat_gateway/apps/gateway-baileys/src/history/service.ts`
- `/home/airhon/Proyectos/multi_chat_gateway/apps/gateway-baileys/src/history/mapper.ts`
- `/home/airhon/Proyectos/multi_chat_gateway/apps/gateway-baileys/src/history/rate-guard.ts`
