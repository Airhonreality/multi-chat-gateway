# Investigación: ancla de HISTORY_SYNC_ON_DEMAND (Baileys 7.1.1)

Fecha: 2026-12-14. Alcance: solo lectura. No se modificó el repo ni se hizo commit. Único archivo creado: este.

Leyenda de evidencia:
- **VERIFICADO**: leído en código (local o en la rama por defecto del repo fuente) o en la propia API de GitHub.
- **REPORTADO**: experimento o síntoma descrito en un issue/PR por un tercero. No lo hemos reproducido.
- **SUPUESTO**: inferencia nuestra sin prueba directa.

Fuentes del código local: `~/mcg-experimentos/exp7/node_modules/@whiskeysockets/baileys` (7.1.1) y `~/mcg-experimentos/exp7/node_modules/protococktail` (proto).

---

## 1. Respuestas directas

### P1. ¿Funciona el ancla con `fromMe: true`?

**Sí, en principio**, pero el ID del ancla importa más que `fromMe`.

- VERIFICADO: `fetchMessageHistory` envía el JID, `oldestMsgFromMe`, `oldestMsgId` y el timestamp sin transformarlos (`lib/Socket/messages-recv.js:102-116`). No hay ningún filtro por `fromMe`.
- REPORTADO (wacli #371, harness whatsmeow sobre la misma sesión y el mismo chat):
  - `fromMe=true` con ID `AC…` (generado por el teléfono): responde con 20 mensajes.
  - `fromMe=true` con ID `3EB0…`: silencio, en dos intentos separados.
  - `fromMe=false` con `AC…`: responde.
  - Conclusión del autor: el prefijo del ID (dispositivo que lo generó) es lo que separa respuesta de silencio, no `fromMe`.
- VERIFICADO: `generateMessageID()` produce `'3EB0' + 18 bytes hex` (`lib/Utils/generics.js:151`). Todo mensaje que genera Baileys, incluido lo que envía nuestro gateway, lleva ese prefijo. Un ancla propia puede caer en el caso que #371 describe como silencio.
- SUPUESTO: que WhatsApp Web y Baileys compartan el prefijo `3EB0` por el mismo motivo (ambos son dispositivos vinculados). El código lo sugiere; no está probado en servidor.
- Hay reportes de respuestas vacías o silenciosas con anclas propias o de dispositivo vinculado: wacli #371 (cerrado, completado) y su corrección del 2026-08-25, que indica que también hay anclas `AC…` sin respuesta, sin una propiedad local que las distinga.

### P2. ¿Usar el JID de teléfono para chats `@lid`? ¿Cómo se mapea LID↔PN?

**No hay una regla universal. Depende del chat, y el teléfono responde a una sola de las dos identidades.**

- REPORTADO (wacli #444, cerrado con PR #457): en 0.19.0, las peticiones a `@lid` de 1:1 no recibían respuesta. La misma petición a `@s.whatsapp.net` respondía en ~1 s, con el mismo store y el mismo chat. En otro chat ocurría lo contrario. El autor original concluye que el primario “archiva algunos chats bajo el número y otros bajo el LID, y solo responde a la identidad que usa”. Un segundo comentario lo confirma con ~110 chats: 30 sin respuesta.
- REPORTADO (mautrix/whatsapp #969, abierto, 2026-10-08): con `@lid` como chat, 449 peticiones de DM y 0 respondidas. Tras pedir por `<pn>@s.whatsapp.net`, 5/5 respondidas en 1–2 s. Las respuestas se reenrutan después a LID.
- VERIFICADO (código de mautrix, rama `main`, `pkg/connector/backfill.go`, función `fetchMessagesFromPhone`): si el portal es LID, usa `GetPNForLID` y pide por el PN. Eso ya está en `main` a 2026-12-14. El issue #969 describe el parche que lo introdujo.
- VERIFICADO (wacli, `internal/app/backfill.go`, `requestIdentities`): pide primero por LID y, si no hay respuesta, reintenta por PN. Recuerda la identidad que funcionó.

Mapeo LID↔PN en Baileys 7.1.1:
- VERIFICADO: `LIDMappingStore` con caché LRU de 7 días (`lib/Signal/lid-mapping.js`). `getLIDForPN` (línea 83) y `getPNForLID` (línea 199) leen caché y almacén. En las líneas leídas no vi una llamada de red para la ruta inversa LID→PN (`lib/Signal/lid-mapping.js:199-240`).
- VERIFICADO: las fuentes de mapeo son el sobre de los mensajes en vivo (`extractAddressingContext`, `lib/Utils/decode-wa-message.js:69-93`; `remoteJidAlt`, línea 206), los `lidPnMappings` del history sync (`lib/Utils/history.js:40-68`, `process-message.js:382-388`) y las respuestas de usync.
- VERIFICADO: en mensajes de historial la clave puede no traer `remoteJidAlt`. Lo afirma Evolution PR #2663 y también discussion #2551, donde se pregunta cómo resolver `@lid` en `messaging-history.set` sin respuesta aceptada.
- Nuestro gateway no usa ningún mapeo. Pasa `key.remoteJid` tal cual llega (`history/service.ts:421-424`), así que en 1:1 será LID o PN según el mensaje original.

### P3. ¿Qué hacen los demás clientes?

Ver tabla de la sección 2.

### P4. Issues o PR sobre respuesta vacía o ausente

| Repo | Ref | Estado | Qué dice | Relevancia |
|---|---|---|---|---|
| Baileys | #2452 | cerrado (`reason=completed`), sin PR de arreglo enlazado que vi | PDO aceptada, `messaging-history.set` nunca llega. Reproducido en rc-7/rc-13. Un comentario: “funciona en rc-13 (Android)”. El último comentario es del bot de inactividad | Alta |
| Baileys | #1934 | cerrado | Tras desactivar `shouldSyncHistoryMessage`, `fetchMessageHistory` no devuelve nada | Media |
| Baileys | #2580 | cerrado | ON_DEMAND no dispara `messaging-history.set`. Varios comentarios dicen que se arregló en rc-13 (commit `5ddc231`) | Media |
| Baileys | PR #2853 | abierto | Propone `privacy_sensitive='1'` solo en ON_DEMAND y normalizar ms→s si el valor es >1e11. Dice que sin el atributo el servidor descarta en silencio | Alta (sin verificar) |
| Baileys | PR #2616 | cerrado | Ejemplo pasaba segundos al campo `Ms`; reconoce que no resuelve #2452 | Baja |
| Baileys | discussion #2551 | abierta | `fromMe` sin PN en history sync; sin respuesta aceptada | Media |
| Baileys | PR #2744 | cerrado, sin fusionar | Propone recuperar el alt JID del almacén de mapeos cuando el servidor omite `*_pn` | Baja |
| whatsmeow | #759 | cerrado | “No llegan eventos al pedir ON_DEMAND”. Sin solución; un comentario dice que no es posible | Baja |
| whatsmeow | PR #1205 | cerrado, sin fusionar | Expone el ID de correlación de ON_DEMAND en `events.HistorySync` | Baja |
| mautrix/whatsapp | #969 | abierto | DMs por LID: 449 peticiones, 0 respuestas. Con PN: respuesta en 1–2 s | Alta |
| wacli | #371 | cerrado | Ancla `3EB0…` sin respuesta; experimento con `fromMe` y prefijos | Alta |
| wacli | #444 | cerrado (PR #457) | 1:1 por LID sin respuesta; por PN sí | Alta |
| wacli | #427 | cerrado | Resolver identidades PN/LID en backfill | Media |
| Evolution API | PR #2663 | abierto | Resolver `@lid` en history sync; claves sin `remoteJidAlt` | Media |

No encontré en Baileys issues con las frases literales “history empty” o “no messages returned”. La búsqueda con `oldestMsgFromMe` no devolvió nada.

---

## 2. Qué ancla y qué JID usan los clientes que sí funcionan

| Cliente | chatJid | Ancla | Unidad del timestamp | `privacy_sensitive` | Evidencia |
|---|---|---|---|---|---|
| whatsmeow (`BuildHistorySyncRequest`) | `lastKnown.Chat` (lo pasa el llamador) | Mensaje más antiguo local, con `IsFromMe` real | Segundos (comentario en el código: “despite the field name… seconds”) | Sí, `attrs["privacy_sensitive"]="1"` para ON_DEMAND | VERIFICADO `send.go:581-605` y `1062-1069` (rama `main`) |
| mautrix-whatsapp | PN si hay mapeo LID→PN; si no, el portal | Mensaje más antiguo del portal en DB (`GetFirstPortalMessage…` si falla el parseo); `fromMe` = sender propio | Segundos (vía whatsmeow) | Sí (whatsmeow) | VERIFICADO `pkg/connector/backfill.go`; REPORTADO #969 |
| wacli | LID primero; reintento con PN | `GetOldestMessageInfo` sin filtro de usabilidad; si no responde, anterior local | Segundos (vía whatsmeow) | Sí (whatsmeow) | VERIFICADO `internal/app/backfill.go`; REPORTADO #371, #444 |
| whatsapp-rust | `chat_jid` del llamador | Mensaje de referencia | Según el wire | Sí, `PrivacySensitiveType::OnDemand` = `"1"` | VERIFICADO `wacore/src/types/message.rs:130-133`, `classify.rs:331` |
| parula | `room.id` | Mensaje más antiguo de la sala | Segundos (comentario en el código) | No visto | VERIFICADO `WhatsAppHistorySync.ts` |
| BaileysCSharp / Unison | `RemoteJid` de la clave | Clave del mensaje más antiguo | Milisegundos | No | VERIFICADO (código); sin evidencia de funcionamiento |
| Evolution API | `received.key` | Solo disparador de prueba `'onDemandHistSync'` | `messageTimestamp` en segundos al campo ms | No | VERIFICADO `whatsapp.baileys.service.ts:1117`; no es un backfill |
| **gateway (nosotros)** | `key.remoteJid` tal cual | Mensaje más antiguo visto, en vivo o de historial (`history/service.ts:332`) | **Milisegundos por defecto** (`service.ts:424-425`, `cursor_unit` ausente = `ms`) | No (Baileys 7.1.1 no lo añade) | VERIFICADO |

Diferencias con el gateway que importan:
1. Unidad: whatsmeow, parula y mautrix (vía whatsmeow) usan segundos en el campo `…Ms`. Nosotros usamos milisegundos. Los clientes que reportan respuestas usan segundos.
2. `privacy_sensitive`: la rama `main` de whatsmeow y whatsapp-rust lo envían. Baileys 7.1.1 no (`grep privacy_sensitive` sobre `lib/` no devuelve nada). Baileys 7.1.1 sí manda `push_priority: 'high_force'` y `<meta appdata>` (`lib/Socket/messages-send.js:371-396`).
3. Identidad del chat: mautrix y wacli prueban PN o LID; nosotros solo usamos lo que llegó en el mensaje.
4. Anclas: wacli y mautrix toman el mensaje más antiguo de la BD, sin filtrar por ID. Nosotros tomamos el más antiguo visto en vivo o en historial, lo que puede incluir mensajes que enviamos (`3EB0`).

Dos cosas del gateway que conviene tener en cuenta:
- `history/service.ts:441-455`: si la respuesta llega con 0 mensajes válidos, el chat se marca `complete` sin reintento. Un silencio (timeout) sí es un error y se reintenta. Por eso una respuesta vacía y un silencio se ven distinto en el log, pero las dos acaban parando el backfill.
- `history/service.ts:332`: `advanceCursor` se llama también para mensajes en vivo. El cursor puede apuntar a un mensaje que enviamos nosotros.

---

## 3. Hipótesis más probable para respuestas vacías y cómo comprobarla

### Ranking (de más a menos probable, para un 1:1 con respuesta vacía)

1. **Identidad del chat (LID vs PN).** Es la explicación con más evidencia independiente: wacli #444 (por chat, con comparación 0.18.2 vs 0.19.0) y mautrix #969 (449 vs 0, y 5/5 con PN). Nuestro gateway siempre pide por la identidad del mensaje original. Para grupos no aplica (`@g.us` respondió en wacli y mautrix).
2. **Ancla generada por un dispositivo vinculado (`3EB0…`).** Plausible, con un experimento controlado reportado (wacli #371). Afecta a nuestros propios envíos y a mensajes de WA Web. Es compatible con el punto 1 y no lo excluye.
3. **Unidad de timestamp.** Solo hay evidencia en código (whatsmeow, parula y mautrix usan segundos). La afirmación de PR #2853 de que ms produce error 479 es un SUPUESTO de terceros, sin prueba pública.
4. **`privacy_sensitive` ausente.** Baileys 7.1.1 no lo envía; whatsmeow y whatsapp-rust sí. PR #2853 lo propone y dice que sin el atributo el servidor descarta en silencio. Es coherente con #2452, pero el reporte de “funciona en rc-13” no lo descarta.
5. **Filtro en el gateway.** No es una causa de la falta de respuesta, pero una respuesta vacía marca el chat como completo (`service.ts:453`). Conviene corregirlo independientemente.

Lo que descartaría: `fromMe` como causa directa (el experimento de #371 sugiere que `fromMe=true` funciona con IDs del teléfono), y el límite de profundidad (en #371 se devolvieron mensajes más antiguos que el ancla que había fallado).

### Cómo comprobarlo

Paso 0, sin tocar nada: revisar los logs del gateway. `history.on_demand_request` (`service.ts:427`) y `history.on_demand_response` (`service.ts:265`). Si hay `on_demand_response` con 0 mensajes, el teléfono respondió vacío (la identidad o el ancla no le sirven). Si solo hay timeout, es silencio (la identidad o el ancla no se resuelven, o falta el atributo). Esto distingue los dos casos sin experimentos.

Paso 1, matriz en `~/mcg-experimentos/exp7` (no en el repo):
- Un chat 1:1 con más de 50 mensajes en el teléfono y un ancla recibida (ID de teléfono, no `3EB0`).
- Variables: chat por LID y por PN; unidad ms y s; `privacy_sensitive` off/on (parche local en `sendPeerDataOperationMessage`, `messages-send.js:371-396`, solo para ON_DEMAND).
- Criterio: `messaging-history.set` con `syncType` 6 y `peerDataRequestSessionId` igual al devuelto, con mensajes del chat, en menos de 60 s. Registrar también el atributo `error` del `ack` (`messages-recv.js`).
- Son 8 combinaciones. Cada una tarda hasta 90 s. El teléfono debe estar conectado. Vigilar los códigos 429/403 para no disparar el rate-guard.

Paso 2: repetir el paso 1 con un ancla propia (`3EB0`, `fromMe=true`) para confirmar el punto 2.

Si el paso 1 da respuesta solo con PN o solo con LID, la corrección es elegir la identidad por chat (como hacen wacli y mautrix), con reintento.

---

## Limitaciones
- No hemos probado en vivo. Todo lo marcado como REPORTADO viene de terceros.
- Las citas de whatsmeow, mautrix, wacli, parula y whatsapp-rust son de sus ramas por defecto a 2026-12-14, no de una versión fijada. Los números de línea de esos repos pueden cambiar.
- PR #2853 está abierto y no lo hemos probado.
- No leímos en detalle zylos-ai/zylos-whatsapp#16 (solo el título) ni PR Baileys #919.

## Fuentes (27)

Código:
1. Baileys 7.1.1 local: `lib/Socket/messages-recv.js:102-116`, `lib/Socket/messages-send.js:371-396`, `lib/Utils/process-message.js:345-393`, `lib/Utils/history.js:40-68`, `lib/Signal/lid-mapping.js:83,199-240`, `lib/Utils/generics.js:151`, `lib/Utils/decode-wa-message.js:69-93,206`, `lib/Defaults/index.js:67-69`
2. https://github.com/tulir/whatsmeow/blob/main/send.go
3. https://github.com/mautrix/whatsapp/blob/main/pkg/connector/backfill.go
4. https://github.com/openclaw/wacli/blob/main/internal/app/backfill.go
5. https://github.com/openclaw/wacli/blob/main/internal/wa/client.go
6. https://github.com/oxidezap/whatsapp-rust/blob/main/wacore/src/types/message.rs
7. https://github.com/oxidezap/whatsapp-rust/blob/main/wacore/src/send/classify.rs
8. https://github.com/parula-app/parula (`app/logic/Chat/WhatsApp/WhatsAppHistorySync.ts`)
9. https://github.com/WhiskeySockets/BaileysCSharp (`Core/Utils/PlaceholderResend.cs`)
10. https://github.com/MaskNinjaSquared/Unison (`FetchMessageHistoryUseCase.cs`)
11. https://github.com/evolution-foundation/evolution-api/blob/main/src/api/integrations/channel/whatsapp/whatsapp.baileys.service.ts

Issues y PRs:
12. https://github.com/WhiskeySockets/Baileys/issues/2452
13. https://github.com/WhiskeySockets/Baileys/issues/1934
14. https://github.com/WhiskeySockets/Baileys/issues/2580
15. https://github.com/WhiskeySockets/Baileys/pull/2853
16. https://github.com/WhiskeySockets/Baileys/pull/2616
17. https://github.com/WhiskeySockets/Baileys/discussions/2551
18. https://github.com/WhiskeySockets/Baileys/pull/2744
19. https://github.com/tulir/whatsmeow/issues/759
20. https://github.com/tulir/whatsmeow/pull/1205
21. https://github.com/mautrix/whatsapp/issues/969
22. https://github.com/openclaw/wacli/issues/371
23. https://github.com/openclaw/wacli/issues/444
24. https://github.com/openclaw/wacli/pull/457
25. https://github.com/openclaw/wacli/issues/427
26. https://github.com/evolution-foundation/evolution-api/pull/2663
27. https://github.com/zylos-ai/zylos-whatsapp/issues/16 (solo título)
