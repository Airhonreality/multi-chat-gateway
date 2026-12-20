# Diseño del pipeline de sincronización (fase 2)

- **Fecha:** 2026-12-19, 11:34 hora local (UTC−05:00); revisado el 2026-12-19 tras la revisión del director, y el 2026-12-20 tras D44 y D45 y tras la segunda revisión (D46 a D52) y la aceptación (D53 a D55).
- **Rama:** feat/motor-agentes-mcp.
- **Commit base:** 924da2a (`git rev-parse --short HEAD` al redactar). HEAD el 2026-12-20 es 06aaf14: entre e3ffae3 y 06aaf14 no cambió ningún fichero de código citado (`git diff --name-only`, §10.1); las líneas citadas son válidas en esos commits.
- **Estado:** aceptado por el director (D53); ejecutable; no requiere aprobación previa. Revisión del director: CON ERRORES; sus correcciones (H1 a H5, M1 a M10, B1 a B5), D38 a D42, D44 y D45 están aplicadas (D43 no afecta al diseño). Segunda revisión independiente: CON ERRORES; sus puntos (R2-8 a R2-17) y las decisiones D46 a D52 están aplicados en esta versión (ver «Revisión del director» al final). Sin commit: no se comitea hasta que la revisión dé COMPLETO (B5).
- **Alcance:** este documento no modifica código, bases ni capturas. Es la fase F2 de la misión.
- **Corte (D5):** 00:00 del día anterior a la fecha de ejecución de cada pasada, en America/Bogota (UTC−05; `date` muestra `-05`). Cada informe registra su fecha de corte y su epoch. Corte de las cifras de este documento (ejecución del 2026-12-19): 2026-12-18T00:00:00−05:00 = 2026-12-18T05:00:00Z (epoch 1797570000).

Convenciones:
- C1–C10 y D1–D13 son los de la misión (`~/.cache/mcg-work/mision/mision-original-20261219.md`). "D13 (registro)" es la D13 de `docs/decisiones-director.md` (reinicio del gateway). La misión usa D13 para la identidad desde cero: son decisiones distintas con el mismo número.
- AC1–AC7 son las siete causas de la auditoría (`~/.cache/mcg-work/informes/resumen-auditoria-20261219.md`), para no confundirlas con C1–C10. AC1 a AC6 equivalen a CA1 a CA6 de la fase 1 (`docs/diagnostico-orden-y-lectura.md`), que no lista AC7 (contacto que escribe vacío).
- Las cifras del diagnóstico D8 (`~/.cache/mcg-work/informes/diagnostico-d8-20261219.md`) se citan tal cual, sin recalcularlas.
- Las cifras de captura salen del prefijo fijo de 2.575 líneas (16.635.011 bytes, sha256 `cb917cc8…`), que coincide con el manifest de las 11:21:48. El gateway sigue escribiendo: la captura viva tiene 3.075 líneas a las 14:21. Ninguna cifra usa el fichero vivo ni el manifest vivo.
- Este documento no incluye nombres de contacto, números de teléfono, JIDs reales ni texto de mensajes. Los elementos se nombran con marcadores (CHAT_1, MSG_1) o con conteos.

### 0.1 Decisiones de diseño (DP)

Decisiones que este documento toma por su cuenta. No vienen de la misión. Conviene registrarlas en `docs/decisiones-director.md` al aprobarlas.

- **DP1 · Corte.** La pasada ingiere la captura completa. El corte no filtra la ingesta: define los conjuntos de verificación de C1, C3 y C9 (mensajes con marca anterior al corte) y la forma de comprobar C8 (§4.4). Motivo: la bandeja debe mostrar la última actividad real, y el corte sirve para medir sobre datos estables.
- **DP2 · Prioridad de nombres.** Agenda > nombre de chat > pushName. Dentro del mismo rango gana la observación más reciente por marca del evento; en empate, orden lexicográfico del texto. Es una función de conjunto: no depende del orden de llegada (C5, §2.4).
- **DP3 · Una sola función de nombre real** (`esNombreReal`, en packages/core) para gateway, db y web. Rechaza textos con forma de teléfono, como ya hace el gateway y no hace la web.
- **DP4 · Causas finales de medio (D1, D42, D51).** Son exactamente las cuatro de D1: `telefono_no_responde`, `telefono_sin_medio`, `error_descarga_persistente` y `sin_clave`. No hay causas añadidas. El motivo fino va en un campo `detalle`, que no es un estado: `sin_url_en_historial`, `fuera_de_retencion`, `expirado_tras_reenvio`, `sin_mediakey_en_historial`, `demasiado_grande`, `infra_agotada` y `cola_reenvio_agotada`. Un medio mayor que maxMediaBytes no es final: pasa a `pidiendo_reenvio` y, si el reenvío falla o llega al tope, termina en `error_descarga_persistente` con detalle `demasiado_grande` (D51). El camino de medios es único (§2.3).
- **DP5 · Motivo `sin_clave` del mapper.** Hoy el mapper usa `sin_clave` para un mensaje sin identificador (mapper.ts:230). Se renombra `sin_identificador` para no chocar con la causa de medio `sin_clave` de D1.
- **DP6 · Chats sin ancla válida.** Un chat sin ancla válida (ningún mensaje recibido con marca válida) queda `partial` con motivo `sin_ancla_valida`, nunca `complete` (AC5, D50). El ancla propia no se usa (service.ts:424-431). Una respuesta no vacía que no avanza el cursor queda `partial` con motivo `cursor_no_avanza` (recomendación 2 de la auditoría).
- **DP7 · Replay sin atajos.** La pasada entra por la misma ruta de ingesta que producción (`apps/web/src/app/api/gateway/events/route.ts:30`) sobre bases nuevas. Ningún script escribe en la base directamente.
- **DP8 · Red en dos modos** mediante un puerto `Red`. Modo `viva`: el gateway vinculado ejecuta descargas, reenvíos y peticiones de historial. Modo `grabada`: las respuestas se leen de `red.jsonl`, grabado en la pasada viva. Así las pasadas A y B de C1 son deterministas sin abrir un segundo socket con las mismas credenciales: un socket que entra con la misma sesión provoca el cierre por conflicto que ya contempla `socket.ts:246-253`.
- **DP9 · Contador de intervenciones (C10)** con cuatro componentes (§6).
- **DP10 · Inventario.** `reregistrar-gateway.ts` (39cbc1b) y `ensure-dev-org.ts` (38f20aa) escriben en la base y no estaban en D9. Confirmado por D46: entran en D9 (§5). Su lógica pasa al subcomando de arranque `base-nueva`, y los dos scripts se eliminan en la unidad 6 de F3.
- **DP11 · Cuota de reenvíos:** 10 por minuto como valor inicial. Es una propuesta sin medir; se ajusta en F4.
- **DP12 · Muestra de WhatsApp Web para C3 y C9:** 5 chats, solo entre los que no tienen mensajes sin leer. No se abre ningún chat con no leídos. Motivo: abrir un chat marca como leídos los mensajes pendientes. Es la regla que D45 registra; no se ha medido en este diseño (§10). La comparación de mensajes usa hash del texto normalizado. C3 y C9 solo tienen esta muestra de 5 chats; el resto se verifica sobre la base (M10).
- **DP13 · Respuestas de historial (D38).** La pasada usa como respuestas de historial los bloques ON_DEMAND que la captura ya contiene. Una petición sin bloque que la empareje deja el chat en `pendiente_de_red` (§2.1). Ese estado se queda en el gateway (`history_chats`): la base solo recibe `pending`, `importing`, `complete` y `partial`, así que no hace falta migración. Motivo: D37 no recogía las respuestas ON_DEMAND, y D12 exige replay sin red.

---

## 1. Entrada: eventos crudos

### 1.1 Eventos de la captura y etapas que los usan

El censo del prefijo verificado (lectura en streaming con jq) da 15 tipos. Sus recuentos coinciden con `countsByEvent` del manifest y suman 2.575 = `totalRecords`.

| Evento | Registros | Usado por | Campos usados |
|---|---|---|---|
| messages.upsert | 551 | (e) mensajes, (f) medios, (c) nombres | payload.messages[]: key.remoteJid, key.id, key.fromMe, messageTimestamp, message, pushName |
| messaging-history.set | 483 | (a), (b) identidad, (c) nombres, (d) chats, (e) mensajes | chats[].id, chats[].name, chats[].messages[].message (embebidos), messages[] (nivel superior), contacts[] (id, name, notify), lidPnMappings[] (lid, pn), syncType, isLatest, peerDataRequestSessionId |
| contacts.upsert | 690 | (b) identidad, (c) nombres | [].id, name, lid, phoneNumber |
| lid-mapping.update | 689 | (b) identidad | lid, pn |
| contacts.update | 3 | (c) nombres | [].id, notify |
| connection.update | 26 | no (estado de conexión) | — |
| creds.update | 22 | no (identidad del dispositivo) | — |
| messaging-history.status | 2 | no (sin manejador en socket.ts) | — |
| settings.update | 3 | no | — |
| chats.update | 87 | no (el gateway no lo suscribe) | — |
| chats.lock | 1 | no | — |
| labels.edit | 5 | no | — |
| labels.association | 2 | no | — |
| messages.delete | 2 | no (fuera de C1–C10, §10) | — |
| messages.update | 9 | no (fuera de C1–C10, §10) | — |

Nota: el gateway procesa 5 eventos (`socket.ts:220-285`: creds.update, connection.update, messages.upsert, contacts.upsert, messaging-history.set). La captura guarda 15 tipos. El mecanismo que escribe los otros 10 no se ha leído en detalle (§10).

### 1.2 Cifras de entrada (prefijo verificado)

| Concepto | Cifra |
|---|---|
| Ocurrencias de mensaje | 19.939 = 551 (tiempo real) + 18.202 (historial, nivel superior) + 1.186 (embebidos en chats[].messages) |
| Claves únicas (chat, id) | 17.508 |
| Duplicados | 2.431 = 1.245 repeticiones dentro del historial de nivel superior + 1.186 embebidos que ya están en el nivel superior. Embebidos sin equivalente: 0 |
| Tiempo real sin equivalente en historial | 551 (ninguna clave coincide) |
| Mensajes únicos por tipo de contenido | conversation 10.766; extendedTextMessage 1.094; imageMessage 2.047; audioMessage 1.558; documentMessage 313; videoMessage 148; stickerMessage 51; otros 51 |
| Sin contenido o de protocolo (descarte con contador) | 1.480 = 706 sin tipo + 701 protocolMessage + 73 messageContextInfo |
| Entrantes / salientes (únicos) | 8.438 / 9.070 |
| Antes del corte / desde el corte (únicos) | 16.919 / 589. Sin marca temporal: 0 |
| Medios propios (únicos) | 4.117: image 2.047, audio 1.558, document 313, video 148, sticker 51, ptv 0. Con URL: 4.116. Sin URL ni miniatura: 1. Sin mediaKey: 1. Antes del corte: 4.110 |
| Medios citados (dentro de quotedMessage) | 290 objetos. No son medios del mensaje |
| Chats en la lista | 515 = 101 individuales + 399 @lid + 15 grupos |
| Chats con mensajes únicos | 506 identificadores: 504 de la lista de chats y 2 @lid fuera de ella. Con entrante: 222. Solo con mensajes propios: 284. Chats de la lista sin mensajes en la captura: 11 |
| Estados (status@broadcast) | 0 en el prefijo (`grep -c`: 0 líneas). Fuera del prefijo, la captura viva tiene 22 líneas con la cadena (medido a las 14:21); no entran en esta pasada |
| Identificadores distintos (chats, mensajes y contactos) | 1.643 = 1.227 individuales + 401 @lid + 15 grupos |
| Con nombre real en alguna fuente | 1.238. Por fuente (identificadores distintos): agenda 686 (contacts.upsert) y 15 (historial); notify 655 (historial) y 1 (contacts.update); nombre de chat 15; pushName de mensaje 2 |
| Sin nombre real | 405 = 34 individuales (se muestra su número) + 371 @lid |
| De los 371 @lid sin nombre | 367 tienen número por mapeo. 4 no tienen nombre ni número |
| Mapeo @lid → número | 1.312 @lid distintos en los eventos. De los 401 @lid del universo, 369 tienen mapeo. 0 @lid con dos números. 8 números con dos @lid (riesgo de duplicado, C7) |

Las cifras son de entrada. El pipeline no se ha ejecutado.

Fuente de las cifras: recalculadas el 2026-12-19 sobre el prefijo fijo con los programas de `~/.cache/mcg-work/tmp/fig/` (`fig-1b.jq` y `fig-2c.jq` para mensajes, medios y chats; `fig-3b.jq` para nombres; mapeos con el comando de §10.1). Todas coinciden con esta tabla salvo los chats sin mensajes: 11 de la lista, y 2 identificadores @lid con mensajes que no están en la lista (la versión anterior decía 9).

**Historial de la vinculación (D37, corregida por D38).** `messaging-history.set`: 483 registros. Por `syncType`: 6 (ON_DEMAND) 477; 3 (RECENT) 2; 0 (INITIAL_BOOTSTRAP) 1; 1 (INITIAL_STATUS_V3) 1; 4 (PUSH_NAME) 1; 5 (NON_BLOCKING_DATA) 1. Los 477 ON_DEMAND llevan `peerDataRequestSessionId`. Contienen 9.563 mensajes de nivel superior y 467 embebidos; 467 registros tienen mensajes y 10 no tienen ninguno.

---

## 2. Máquinas de estados

### 2.1 Chat

Estados: `pending`, `importing`, `complete`, `partial` y `pendiente_de_red` (este último, nuevo por D38). Los cuatro primeros ya existen en `history_chats.state` (store.ts:17, :93) y en el enum de la base (schema.ts:71). `pendiente_de_red` se queda en el gateway (DP13). Se añade un motivo obligatorio cuando el estado es `partial` o `pendiente_de_red` (D96: `importing` es transitorio y no lleva motivo): `sin_ancla_valida`, `limite_mensajes`, `cursor_no_avanza`, `error_persistente`, `pausa_whatsapp`, `sin_bloque_on_demand`. `complete` lleva el motivo `completo_segun_whatsapp` (D3 de la misión). `sin_ancla_valida` significa que el chat no tiene ningún mensaje recibido (fromMe false) con marca válida (I-C3), incluidos los chats sin mensajes; el ancla propia no cuenta (D50).

| Desde | Hasta | Condición |
|---|---|---|
| pending | importing | Se registra la primera ancla válida (mensaje recibido con marca válida, D50) y se encola el recorrido |
| pending | partial / sin_ancla_valida | Termina la sincronización sin ancla válida |
| partial / sin_ancla_valida | pending | Llega una ancla válida |
| importing | importing | Respuesta no vacía que avanza el cursor hacia mensajes más antiguos |
| importing | complete / completo_segun_whatsapp | Respuesta vacía con ancla válida, o respuesta de menos de n mensajes (n = blockSize, ver el emparejamiento de abajo) que avanza el cursor (D3). Una respuesta vacía con ancla propia no cierra el chat (D50) |
| importing | partial / cursor_no_avanza | Respuesta no vacía que no avanza el cursor (DP6) |
| importing | partial / limite_mensajes | maxMessagesPerChat > 0 y se alcanza el límite (config.ts:136) |
| importing | partial / error_persistente | Se agotan maxAttempts intentos fallidos (no de infraestructura; config.ts:137) |
| importing | partial / pausa_whatsapp | 403 o 429 de historial: pausa global y el chat espera (service.ts:583-587) |
| partial / error_persistente, partial / pausa_whatsapp | importing | Reconexión (store.ts:261, service.ts:394) |
| importing | pendiente_de_red / sin_bloque_on_demand | Petición sin bloque ON_DEMAND que la empareje (D38) |
| pendiente_de_red | importing | Llega un bloque que cumple el emparejamiento de abajo, o reconexión con red viva |
| pendiente_de_red | pendiente_de_red | Fin de pasada sin bloque: el chat no se da por completo y el informe lo cuenta (D38) |

Terminal: `complete`. No se reabre. Desaparece el atajo actual de reabrir un chat complete al llegar una ancla (store.ts:393-409 y :460-463; `encolar-backfill.ts`).

Invariantes:
- **I-C1.** complete ⇒ hay ancla válida (mensaje recibido con marca válida, D50) y al menos una respuesta de recorrido (no vacía, o vacía con ancla válida). Es D3.
- **I-C2.** El punto de partida de un recorrido es el ancla de D3 (el cursor entrante si existe, si no el propio más antiguo), aunque el propio sea más reciente. Dentro de un recorrido, el cursor solo retrocede (la marca más antigua vista). Enmendado por D90.
- **I-C3.** La unidad del cursor es segundos (D27). Una marca fuera de [1e9, 4.102.444.800) s (de 2001 a 2100) no mueve el cursor y se cuenta como `hora_invalida` (D69, D71). Alineado con el código por D90.
- **I-C4.** status@broadcast nunca es chat (D4).
- **I-C5.** `reconcile.ts` ya comprueba que cada complete tiene sus dos anclas en la base (reconcile.ts:1-14 y :132). La etapa (h) reutiliza esa comprobación como contador de violaciones.

**Emparejamiento de respuestas de historial (D38).** Un bloque es el par (registro `messaging-history.set` con `syncType` 6, chat C); los 467 registros con mensajes dan los bloques de la captura (§1.2). Una petición del pipeline P = (C, t_a, k_a, n) se empareja con el primer bloque B, por `seq` de la captura, que cumpla a la vez. C es el chat; t_a, la marca del ancla en segundos (D27); k_a, la clave del mensaje ancla (`WAMessageKey`, primer argumento de `fetchOlder`, service.ts:577); y n, el número de mensajes pedidos (`blockSize`, config.ts:133):
1. chat(B) = C;
2. B contiene al menos un mensaje de C con marca < t_a (mensajes anteriores al ancla);
3. la marca máxima de los mensajes de C en B es ≤ t_a (ningún mensaje posterior al ancla: el intervalo de la petición es (−∞, t_a]);
4. B no está emparejado con otra petición: cada bloque responde a una sola.

Si ningún bloque cumple, la petición queda sin respuesta: el chat pasa a `pendiente_de_red` (motivo `sin_bloque_on_demand`) y no se da por completo (I-C1). El informe registra cada emparejamiento con el `seq` del bloque usado, y cada petición sin bloque. Prueba en la unidad 3 (§8).

### 2.2 Mensaje

Identidad: (canal, providerMessageId), con índice único en schema.ts:683-685. La cola del gateway usa (chat, id, variante) (store.ts, history_queue). La variante es un parche sobre el mismo mensaje; nunca crea un segundo mensaje.

Estados: `recibido` → `normalizado` → `persistido`. Estados terminales (B3): `persistido` y los descartes, que no se persisten y llevan motivo y contador: `descartado_estado` (D4), `descartado_sin_identificador` (DP5), `descartado_sin_contenido` y `descartado_sin_tiempo`. `recibido` y `normalizado` no son terminales. Los mensajes posteriores al corte se persisten con su marca y quedan fuera de comparaciones e informes (D40, DP1): no son descartes.

| Desde | Hasta | Condición |
|---|---|---|
| recibido | normalizado | Clave y marca válidas (marca en segundos, dentro de rango). Si no, descartado_sin_identificador o descartado_sin_tiempo |
| normalizado | persistido | Upsert por (canal, providerMessageId). Si ya existe, solo se aplican ediciones o eliminaciones más recientes (history.ts:309, mergeHistoryPatch) |
| medio pendiente | medio resuelto | Misma clave. Lo hace la etapa (f) |

Orden (C9): seq se asigna en la etapa (e) por (occurredAt ascendente, providerMessageId ascendente). Es la regla de `orderHistoryMessages` (history.ts:437-452). Se aplica a todos los chats al cierre de cada pasada, no solo al cerrar lote o chat (hoy, `reorderConversationHistory` en history.ts:475).

Invariantes:
- **I-M1.** Como mucho un mensaje por (canal, providerMessageId). El índice único es parcial: solo cubre filas con `provider_message_id` no nulo (schema.ts:683-685, `where provider_message_id is not null`) (B2).
- **I-M2.** seq sin huecos ni repetidos por conversación, y creciente con (occurredAt, providerMessageId).
- **I-M3.** occurredAt es la marca de WhatsApp (messageTimestamp), nunca la hora de inserción. El diagnóstico muestra un caso de 63 minutos de diferencia que con la hora de inserción daría un error falso.

### 2.3 Medio

Estados: `pendiente` (el mensaje ya está publicado sin objeto, service.ts:771-774), `descargando`, `reintento_red`, `en_espera_infra`, `pidiendo_reenvio`, `esperando_reenvio`, y los terminales `disponible` (con objeto) y `no_disponible` (con causa). Los demás no son terminales y tienen tope (I-F1, abajo).

Causas finales (D1, cerradas): `telefono_no_responde`, `telefono_sin_medio`, `error_descarga_persistente`, `sin_clave`. Campo `detalle` (no es estado): `sin_url_en_historial`, `fuera_de_retencion`, `expirado_tras_reenvio`, `sin_mediakey_en_historial`, `demasiado_grande`, `infra_agotada` y `cola_reenvio_agotada` (lista completa de DP4).

| Desde | Hasta | Condición |
|---|---|---|
| pendiente | descargando | Se encola la descarga |
| pendiente | pidiendo_reenvio | Sin mediaKey en el mensaje (detalle `sin_mediakey_en_historial`). Termina en `no_disponible` / `sin_clave` si la respuesta del reenvío tampoco la trae (M3) |
| descargando | disponible | Descarga correcta, con sha256 y subida al almacén |
| descargando | pidiendo_reenvio | Sin URL (AC2), fuera de la ventana de retención (AC1), o error no reintentable 403/404/410 (AC3). Sin importar la antigüedad (D1) |
| descargando | reintento_red | Error sin código HTTP o de red, con intentos < maxAttempts (AC3) |
| descargando | en_espera_infra | Socket caído. No gasta intento |
| en_espera_infra | descargando | Socket conectado otra vez. El fallo siguiente sí cuenta como intento |
| en_espera_infra | pidiendo_reenvio (detalle `infra_agotada`) | Tope: 60 minutos de socket caído por medio, o 3 reconexiones sin descarga. El medio pide el reenvío antes de cerrar (I-F2, D51); su final está en la fila de `pidiendo_reenvio`. Valor propuesto, se fija en F3 (M3, I-F1) |
| reintento_red | descargando | Backoff cumplido |
| reintento_red | pidiendo_reenvio | Se agotan los intentos de red. Una sola vez, para cumplir I-F2 |
| pidiendo_reenvio | esperando_reenvio | Petición enviada dentro de la cuota (DP11). Los reenvíos salen en lotes de hasta la cuota por ventana; el resto espera en `pidiendo_reenvio` sin bloquear otros medios (carriles de config.ts:132) (M3) |
| pidiendo_reenvio | no_disponible / error_descarga_persistente (detalle `cola_reenvio_agotada`, o `demasiado_grande` si la causa es el tamaño, D51) | Cola de reenvío sin salir en 60 minutos (mismo valor propuesto) (M3, I-F1). Entrar en `pidiendo_reenvio` ya cuenta como reenvío pedido (I-F2) |
| esperando_reenvio | descargando | Llega la versión del mensaje con medio y clave |
| esperando_reenvio | no_disponible / telefono_no_responde | Sin respuesta en responseTimeoutMs (120 s, config.ts:140). Hoy esto se etiqueta mal (§2.3, tabla de motivos). Un medio demasiado grande no usa esta causa: ver la fila de `demasiado_grande` |
| esperando_reenvio | no_disponible / telefono_sin_medio | Respuesta sin medio utilizable |
| esperando_reenvio | no_disponible / sin_clave | Respuesta sin clave de cifrado |
| descargando (tras reenvío) | no_disponible / error_descarga_persistente | Falla no reintentable tras el reenvío |
| descargando | pidiendo_reenvio (detalle `demasiado_grande`) | Tamaño declarado mayor que maxMediaBytes (100 MB, config.ts:142). La comprobación ocurre al empezar la descarga, sin bytes: es el único camino (D42). No es estado final: pide el reenvío (D51) |
| pidiendo_reenvio, esperando_reenvio o descargando tras el reenvío (detalle `demasiado_grande`) | no_disponible / error_descarga_persistente (detalle `demasiado_grande`) | Medio demasiado grande cuyo reenvío falla, llega al tope de la cola o sigue demasiado grande (D51) |

Invariantes:
- **I-F1.** Todo medio termina en `disponible` o `no_disponible` (C4: 100 %). Garantía por topes, porque cada estado no terminal tiene uno: `descargando`, por intento, `mediaDownloadTimeoutMs` 300 s (config.ts:145) y `maxAttempts` 5 (config.ts:137); `esperando_reenvio`, `responseTimeoutMs` 120 s (config.ts:140); `pidiendo_reenvio` y `en_espera_infra`, 60 minutos (valor propuesto, se fija en F3). Agotado el tope, el medio pasa a `pidiendo_reenvio` (si venía de `en_espera_infra`) o termina en `no_disponible` con causa de D1 y detalle `cola_reenvio_agotada` (`demasiado_grande` si lo era, D51).
- **I-F2.** `no_disponible` ⇒ `reenvio_intentado = true` (C4: "reenvío al teléfono ya intentado"). `reenvio_intentado` se fija al entrar en `pidiendo_reenvio`, aunque la cola no saque la petición. Ningún camino llega a `no_disponible` sin pasar por `pidiendo_reenvio` (D51).
- **I-F3.** Sin URL y fuera de retención nunca cierran sin pedir reenvío (AC1, AC2).
- **I-F4.** ptvMessage es medio como los demás tipos. Hoy no aparece en mapper.ts:139-146 (búsqueda sin coincidencias).
- **I-F5.** Un medio citado en quotedMessage no genera descarga (290 en la captura).
- **I-F6.** Los contadores (messages_imported, media_uploaded, media_unavailable) son COUNT sobre el estado, no incrementos al procesar. Hoy son incrementos (service.ts:845-846 y :853-854) y no son idempotentes si un elemento se reprocesa.

Motivos actuales y su destino:

| Motivo actual | Dónde | Destino en el diseño |
|---|---|---|
| sin_url_en_historial | service.ts:779 (cierra sin reenvío) | pidiendo_reenvio; causa según resultado; detalle sin_url_en_historial |
| fuera_de_retencion | service.ts:787 (cierra sin reenvío) | pidiendo_reenvio; detalle fuera_de_retencion |
| telefono_sin_medio (sin respuesta) | service.ts:812 (requestResend devuelve null, :880) | telefono_no_responde. Corrección: hoy la falta de respuesta se etiqueta como telefono_sin_medio |
| expirado_en_whatsapp | service.ts:812 | telefono_sin_medio; detalle expirado_tras_reenvio |
| demasiado_grande | service.ts:817; mapper.ts:158-160 | pidiendo_reenvio; si el reenvío falla o llega al tope, error_descarga_persistente con detalle demasiado_grande (DP4, D51) |
| error_descarga | service.ts:1032 (tras cinco intentos) | error_descarga_persistente, tras reenvío (I-F2) |
| sin_clave (mapper.ts:230, mensaje sin identificador) | mapper | Renombrar sin_identificador (DP5). sin_clave pasa a ser causa de medio de D1 |
| no_disponible (valor por defecto) | service.ts:821 | Se elimina |

En la captura: 4.117 medios propios. 4.115 se descargan directamente; 1 sin URL pasa a reenvío; 1 sin mediaKey pasa a reenvío y termina en `sin_clave` si el reenvío no la trae.

### 2.4 Nombre (por identificador)

Fuentes y rango (DP2): agenda (3) > nombre de chat (2) > pushName (1). Cada observación lleva la marca de su evento.

Estados: `vacio` → `provisional` → `real(fuente)`. Provisional es vacío, "(sin nombre)", "@usuario", un JID en bruto, o un texto con forma de teléfono (DP3). La función de validación los rechaza como nombre real (D2). Hoy `esNombreUtil` rechaza teléfonos (contact-names.ts:26-33) y `esNombreProvisional` (packages/core/src/identity.ts:66-74) no. Un número podía contar como nombre real en la web. Estados terminales (B3): `real(fuente)` es absorbente frente a provisional, y un real nunca vuelve a provisional. `vacio` y `provisional` no son terminales. Un real solo se sustituye por otro real de rango superior, o de igual rango y más reciente.

Función de conjunto (idempotente):
- Un real de rango superior sustituye a uno de rango inferior.
- Dentro del mismo rango gana la observación más reciente por marca de evento. En empate, orden lexicográfico del texto.
- Una observación provisional nunca sustituye a un real.
- Un real nunca vuelve a provisional.

Invariantes:
- **I-N1 (C5).** Si existe alguna observación real, el nombre mostrado es real.
- **I-N2.** Sin real, se muestra el número. Sin número (un @lid sin mapeo), se muestra "(sin nombre)" y se cuenta.
- **I-N3.** Una sola función de validación (`esNombreReal`, packages/core), usada por gateway, db y web. Hoy hay cuatro: `esNombreUtil` (contact-names.ts:26), `esNombreProvisional` (packages/core/src/identity.ts:66), `nombreRealWhatsapp` (packages/db/src/nombre-whatsapp.ts:16) y `nombreVisibleContacto` (apps/web/src/lib/contacto-nombre.ts:7).

Reglas actuales que se unifican: `contact-completion.ts:26` gana el primero real para contactos, y `repositories.ts:180` gana el último real para el nombre de chat (AC6). El upsert de contacto escribe "" sin nombre real y sobrescribe (repositories.ts:709-725, AC7).

---

## 3. Etapas del pipeline

Orden lógico de la pasada: (a) → (b) → (c) → (e) escritura de mensajes → (d) chats y anclas → (f) medios → (g) orden → (h) informe. La escritura de (e) va antes que (d) porque las anclas se calculan sobre el conjunto deduplicado y un chat nunca debe quedar complete sin sus mensajes.

Principios comunes:
- **P1 Idempotencia.** Cada etapa es función de (entrada, estado previo) y escribe con claves naturales (tabla de abajo). Reejecutar con la misma entrada no cambia filas: upserts por clave, valores por máximo o coalesce, contadores por COUNT.
- **P2 Ids.** Los ids internos son aleatorios (`randomUUID` en history-repo.ts:215 y live-container.ts:262). La comparación de réplicas usa claves naturales.
- **P3 Orden.** Por marca de WhatsApp (I-M3), nunca por hora de inserción.
- **P4 Red.** Solo a través del puerto `Red` (DP8). Ninguna etapa llama a WhatsApp.
- **P5 Sin escrituras fuera de la pasada** (D9, §5).

Claves naturales para comparar (C1):

| Tabla | Clave natural |
|---|---|
| conversations | (channel_id, chat_jid), índice de schema.ts:562-564 |
| messages | (channel_id, provider_message_id), schema.ts:683-685. Orden dentro de la conversación: seq |
| contact_identities | (channel_id, external_id), schema.ts:517 |
| contacts | (organization_id, phone_e164) cuando hay número, schema.ts:490 |
| media_objects | (object_key), schema.ts:598 |

### 3.1 Etapa (a): normalizar eventos
- **Entrada:** líneas de la captura (o eventos del gateway), en orden de seq.
- **Salida:** registros canónicos en memoria: Chat, Contacto, Mapeo, Mensaje, Estado (descartado), Descarte (con motivo). Cada línea produce de cero a n registros. Ninguna línea se ignora sin contador.
- **Escribe:** nada en la base web. En la cola de trabajo del gateway (SQLite) solo lo que necesitan las etapas de medios y chats.
- **Idempotencia:** función pura de cada línea. Misma entrada, mismos registros y mismo orden.
- **Prueba:** las líneas leídas son 2.575 (= `totalRecords`). Los registros por evento cuadran con `countsByEvent`.

### 3.2 Etapa (b): identidad sin duplicados (C7, D4)
- **Entrada:** mapeos (lid-mapping.update, contacts.upsert con lid y phoneNumber, lidPnMappings del historial) y claves de chat y mensaje.
- **Salida:** identificador canónico por chat. Número (@s.whatsapp.net) si hay mapeo; si no, el @lid; los grupos (@g.us), tal cual.
- **Descarte:** status@broadcast antes de cualquier escritura (D4). Hoy se descarta en service.ts:347-355 y mapper.ts:231. Contador `estados_descartados`.
- **Escribe:** alias de identidad (contact_identities) y reencamina chats y mensajes al identificador canónico. Absorbe la fusión @lid→número que hoy hace `scripts/db/merge-lid-conversations.mjs` (D48, §5).
- **Idempotencia:** el mapeo es un conjunto. Un @lid con dos números se registra como conflicto y no se decide (0 casos en la captura). Un número con dos @lid se fusiona por número (8 casos en la captura).
- **Diferencia con vivo:** el gateway resuelve @lid con el almacén de Baileys (`socket.ts:382-385`). La pasada de replay usa solo los eventos grabados, para que sea reproducible.
- **Métrica final (C7, M5):** pares duplicados en la base final = números con más de un @lid + @lid con más de un número, en `contact_identities`. Esperado: 0. La captura tiene 8 números con dos @lid (§1.2), que la etapa (b) debe fusionar.

### 3.3 Etapa (c): nombres (C5, D2)
- **Entrada:** observaciones de agenda, notify, nombre de chat y pushName, con rango y marca.
- **Salida:** nombre mostrado por identificador canónico, con su fuente y su marca.
- **Escribe:** contacts.display_name y conversations.chat_display_name, solo mediante la función de §2.4. Con coalesce: nunca se escribe "" sobre un real.
- **Idempotencia:** función de conjunto (§2.4).
- **Cifras:** 1.643 identificadores; 1.238 con nombre real; 405 sin nombre real (34 individuales con número, 371 @lid de ellos 367 con número por mapeo y 4 sin nombre ni número).
- **Elimina:** `normalizar-nombres.ts` y `exportar-nombres-gateway.ts` (§5).

### 3.4 Etapa (d): chats y anclas (C2, D3, D27)
- **Entrada:** chats del historial (1.211 entradas; 515 distintos) y mensajes deduplicados de la etapa (e).
- **Ancla:** el entrante más antiguo con marca válida (DP6, D50). No hay ancla propia: el cursor solo avanza con mensajes recibidos con marca válida (service.ts:424-431), y un ancla propia da respuestas vacías. Un chat sin entrante con marca válida queda `sin_ancla_valida` y no se da por completo. Se elige por (marca, id) para que sea determinista. El código actual ya solo ancla entrantes (service.ts:433-447).
- **Cursor:** la marca de la ancla en segundos (D27): `fetchOlder(clave, cursorSegundos, blockSize)`. La opción `cursorUnit` de config.ts:141 vale "ms" por defecto, pero el servicio no la usa (service.ts:575 fija "s"). Se elimina.
- **Recorrido:** peticiones por el puerto Red; cada respuesta produce una transición de §2.1. Cada petición se empareja con un bloque ON_DEMAND según el criterio de §2.1 (D38); sin bloque, `pendiente_de_red`.
- **Escribe:** conversations (existencia y history_state con motivo) y history_chats del gateway.
- **Idempotencia:** ancla y cursor son mínimo y máximo sobre el conjunto. El estado se deriva del conjunto y de las respuestas grabadas.
- **Cifras:** 504 chats de la lista con mensajes, y 2 @lid con mensajes fuera de la lista (506 identificadores); 222 con entrante con marca válida; 284 solo propios; 11 chats de la lista sin mensajes. Con D50, 295 de los 517 identificadores quedan `sin_ancla_valida`: los 284 solo propios y los 11 sin mensajes; ningún chat con entrante queda fuera por marca (§10.1, orden 12). Con el código actual, los 284 sin entrante quedan complete sin recorrer (service.ts:557-561, AC5).
- **Elimina:** `encolar-backfill.ts` y `encolar-backfill-propio.ts` (§5).

### 3.5 Etapa (e): mensajes deduplicados y ordenados (C3, C9)
- **Entrada:** ocurrencias de mensaje de tiempo real, de historial de nivel superior y embebidas.
- **Dedupe:** por (canal, providerMessageId). Dos ocurrencias con la misma clave dan un mensaje; la segunda solo aplica ediciones o eliminaciones más recientes.
- **Escribe:** messages (`tx.messages.save`, history.ts:213). seq se asigna al cierre de la pasada (§2.2).
- **Idempotencia:** la clave impide insertar dos veces; el orden es función del conjunto.
- **Corte (DP1, D40):** todos los mensajes se persisten. Los de marca anterior al corte forman el conjunto de C3 y C9. Los posteriores (589) se persisten con su marca y quedan fuera de comparaciones e informes. C3 y C9 solo se comprueban sobre una muestra de 5 chats (DP12, M10).
- **Cifras:** 19.939 ocurrencias → 17.508 claves; 2.431 duplicados; 1.480 sin contenido; 0 sin tiempo; 589 desde el corte.
- **Embebidos:** hoy se ignoran (socket.ts:282 usa `set.messages`). En la captura no aportan mensajes nuevos (0), pero el pipeline debe leer ambas fuentes y deduplicar, sin depender de esa coincidencia.

### 3.6 Etapa (f): medios (C4, D1)
- **Entrada:** mensajes con medio propio en estado `pendiente` (4.117 en la captura).
- **Salida:** estado final por medio (§2.3): `disponible` con objeto en el almacén, o `no_disponible` con causa y `reenvio_intentado`.
- **Escribe:** media_objects (object_key, sha256) y el contenido del mensaje mediante la ruta existente (postHistory, service.ts:774 y :843).
- **Red:** descargas y reenvíos por el puerto (DP8). Cuota de reenvíos (DP11). Backoff con tope maxAttempts (config.ts:137).
- **Idempotencia:** la clave del proveedor identifica el medio. El estado final es función del mensaje y de la respuesta de red (viva o grabada).
- **Cifras:** 4.117 medios propios; 4.116 con URL; 1 sin URL (reenvío); 1 sin clave (reenvío y sin_clave); 290 citas excluidas.
- **Concurrencia:** 6 carriles de medios (config.ts:132) y 1 de chat (config.ts:129). El resultado no depende del orden de terminación; los contadores son COUNT (I-F6).

### 3.7 Etapa (g): orden de la bandeja (D8, C8)
- **Entrada:** mensajes persistidos por conversación.
- **Regla:** lastMessageAt = max(occurredAt) de todos los mensajes del chat (DP1: sin corte). Se calcula como conjunto al cierre de la pasada. En vivo, la escritura usa greatest.
- **Escribe:** conversations.last_message_at, y nada más (no unread, lastInboundAt ni automode).
- **Idempotencia:** el máximo de un conjunto es idempotente.
- **Orden de la bandeja:** una sola clave, `coalesce(lastMessageAt, createdAt)` descendente y luego `id` descendente (repositories.ts:110-122). La vista no vuelve a ordenar con `?? 0` (inbox-view.ts:180-181).
- **Detalle:** §4.

### 3.8 Etapa (h): informe automático (C1, C7, C10)
- **Entrada:** estado final de la base y contadores de cada etapa.
- **Salida:** informe JSON en la carpeta de la pasada (ver §7). El informe por fase de `docs/` lo redacta el director a partir de él.
- **Contenido:** corte, commit, ventana de intervenciones (§6), entradas por evento, descartes por motivo, estados finales de chats, medios y nombres, violaciones de invariantes (I-C*, I-M*, I-F*, I-N*, I-LMA) con su conteo, `errores_graves` (invariante violada o excepción no controlada en una etapa; C7), hash por tabla con clave natural (C1), contadores de red (`red_no_registrada`, `timeouts`), emparejamientos ON_DEMAND (bloques usados y peticiones sin bloque), chats en `pendiente_de_red` y pares @lid/número duplicados (C7, esperado 0).
- **Escribe:** solo el fichero de informe, con permisos 0600.

---

## 4. Modelo de orden (D8)

### 4.1 Cómo se escribe lastMessageAt hoy (verificado en código)

| Escritor | Dónde | Comportamiento |
|---|---|---|
| Texto entrante en vivo | messaging.ts:426 → repo.save | Asigna occurredAt. repositories.ts:174 lo convierte en greatest |
| Saliente de la app | messaging.ts:153 | Asigna `now` (hora de inserción) |
| Creación de conversación desde historial | history.ts:284 (createHistoryConversation) | NULL |
| Historial (planHistoryInTx) | history.ts:122-232 | No escribe lastMessageAt |
| upsertHistoryMessage | history-repo.ts:191-215 (greatest en :209) | Sin llamadas de producción. Lo llaman los contratos de packages/db/test (history-contract.ts, vía history-repo.test.ts y history-repo.pg.test.ts) |
| ingestInboundText | transactions.ts:175, :283 | Solo tests |

**Corrección al diagnóstico D8.** El informe dice que `history-repo.ts:209` no tiene llamadas "ni en tests". No es exacto: `packages/db/test/history-contract.ts` lo llama (líneas 60-372) y lo ejercitan `history-repo.test.ts` y `history-repo.pg.test.ts`. Sigue sin llamadas en producción, y la conclusión del diagnóstico no cambia. El comentario de history.ts:79-80 dice que el historial sí puede avanzar lastMessageAt; en la práctica no lo hace.

### 4.2 Cifras del diagnóstico D8 (citadas del informe)
- 504 conversaciones; 21.305 mensajes (21.279 de historial y 26 en tiempo real). history_state = complete en 504 de 504.
- last_message_at NULL en 501 (99,4 %). Con valor: 3. De estas, 2 coinciden con el último mensaje real y 1 (CHAT_1) va 5,69 h por detrás. Iguales a created_at: 0.
- Antigüedad del último mensaje real de las 501 NULL: 0 de los días 2026-12-18 o 2026-12-19 (día del diagnóstico y el anterior); 26 de 1 a 7 días; 66 de 7 a 30; 408 de 30 días a 1 año; 1 de más de 1 año.
- Pares desordenados: 77.970 de 126.756 (61,5 %). El top-10 coincide en 3 de 10.
- Ensayo en copia con ROLLBACK (base viva intacta): NULL 501 → 0; difieren 1 → 0; pares desordenados 61,5 % → 0 %; top-10 3/10 → 10/10. Backfill de 502 filas (501 NULL más CHAT_1).

### 4.3 Cálculo dentro del pipeline
1. **Escritura en el camino del historial.** Al persistir un mensaje, `greatest(actual, occurredAt)` mediante un método nuevo del repositorio de conversaciones (`advanceLastMessageAt`), con el SQL de history-repo.ts:209. No se usa `conversations.save()` para esto: hace read-modify-write y reescribe unread, lastInbound y automode (diagnóstico, punto 1).
2. **Recálculo al cierre (etapa g).** lastMessageAt = max(occurredAt) por conversación. Es idempotente y corrige cualquier residuo de la escritura (NULL u hora de inserción).
3. **Contrato del historial (decisión del director, D22).** El historial avanza lastMessageAt y no toca unread, lastInboundAt ni automode. Hay que cambiar las aserciones que dicen lo contrario: `history-ingest.test.ts:207` e `historical-ingest.test.ts:64`. Se cambian en F3 unidad 4.
4. **Sin triggers SQL sobre created_at** (diagnóstico, punto 3): en tiempo real occurred_at es NULL (según el diagnóstico, schema.ts:664-665), y un trigger usaría la hora de inserción.
5. **Bandeja:** coalesce(lastMessageAt, createdAt) en el repositorio (repositories.ts:116) y sin `?? 0` en la vista (inbox-view.ts:181).

### 4.4 Cómo se comprueba C8 con el corte (DP1)
C8 pide que lastMessageAt sea "la hora de su último mensaje real hasta el corte". Se verifica en dos partes:
- **I-LMA (sin corte):** para todo chat, lastMessageAt = max(occurredAt) de sus mensajes persistidos. Valor esperado: 0 diferencias (es lo que la prueba exige; no es un resultado medido).
- **Corte:** para los chats sin mensajes posteriores al corte, lastMessageAt = max(occurredAt) de los mensajes anteriores al corte. Los chats con mensajes posteriores cumplen I-LMA, porque su último mensaje es posterior al corte.
- **Orden de las primeras 50:** se compara con WhatsApp Web por posición en la lista (§7.6), no con las etiquetas de hora. Las etiquetas no bastan dentro del mismo día (navegador-lista §4).

---

## 5. Inventario de scripts (D9)

Comprobado con `git ls-files` y `git log --diff-filter=A` en 924da2a. "Escribe" significa que el script escribe en la base de conversaciones o en la de organización (PGlite o Postgres). Los que solo escriben la cola SQLite del gateway se indican como tal.

**Criterio de D9 (D49).** Un script entra en D9 si escribe en la base o en la captura fuera de un camino del pipeline y no forma parte del arranque del producto. Las migraciones (`migrate.ts`) y el seed de desarrollo (`run-seed.ts`) quedan fuera (D39). «Nuestro» significa que el script tiene commits de la cuenta del usuario: las 22 referencias de commit de esta sección son de esa cuenta (comprobado con `git log`, 2026-12-20). Los ajenos no se tocan.

Fuera del criterio literal: `reencolar-medios.ts`, `encolar-backfill.ts` y `encolar-backfill-propio.ts` escriben solo la cola SQLite del gateway, y `exportar-nombres-gateway.ts` solo escribe un fichero. Siguen en la tabla porque las etapas de §3 absorben su función y se eliminan en la unidad 6 de F3. Son de la lista de la misión (D54) y no son excepciones.

| Ruta | Origen (commit, fecha, asunto) | Escribe | Etapa que absorbe la lógica | Acción |
|---|---|---|---|---|
| apps/gateway-baileys/scripts/reencolar-medios.ts (215 líneas) | a34f487, 2026-12-18, "feat(gateway): script para reencolar los medios hechos desde un id, con --dry-run"; 5c04359 (--ids) | No la base: escribe la cola SQLite del gateway (`HistoryStore`) | (f) medios: el reintento y el reenvío son estados, no un script | Eliminar en F3 unidad 6, con su test |
| apps/gateway-baileys/scripts/encolar-backfill.ts (120) | 8dd3cb6, 2026-12-19, "fix(gateway): un chat cerrado sin cursor se reabre cuando llega su primer ancla entrante" | No la base: escribe la cola SQLite del gateway (`HistoryStore`) | (d) chats: no hay reapertura. Un chat no llega a complete sin recorrido (§2.1) | Eliminar en F3 unidad 6 |
| apps/gateway-baileys/scripts/encolar-backfill-propio.ts (134) | 60e8548, 2026-12-19, "feat(gateway): recorre el historial de chats sin ancla entrante desde su mensaje propio"; 06487a9 (lotes) | No la base: escribe la cola SQLite del gateway (`HistoryStore`) | (d) chats: ancla propia (DP6) | Eliminar en F3 unidad 6 |
| apps/web/scripts/normalizar-nombres.ts (59) | 9270c24, 2026-12-19, "feat(nombres): normaliza los nombres provisionales guardados con el nombre real del gateway" | Sí (PGlite) | (c) nombres. Lo útil de apps/web/src/lib/nombres/normalizar-nombres.ts (142 líneas) pasa a la etapa | Eliminar en F3 unidad 6. Quitar `names:normalize` del package.json |
| apps/web/scripts/exportar-nombres-gateway.ts (47) | 9270c24 | No (produce un fichero de exportación) | (c). Los nombres llegan en los eventos y el export deja de hacer falta. apps/web/src/lib/nombres/export-gateway.ts y su test se eliminan si quedan sin uso | Eliminar en F3 unidad 6. Quitar `names:export` |
| scripts/operacion/reiniciar-conversaciones.mjs (369) | d72b8c4, 2026-12-19, "feat(operacion): script versionado para reiniciar las conversaciones de la base web" (D28) | Sí (purga) | Ninguna: la base vacía de la pasada (`base-nueva`) sustituye a la purga | Eliminar al terminar F3 (D28). Su código queda en git |
| apps/web/scripts/reregistrar-gateway.ts (76) | 39cbc1b, 2026-12-18, "feat(gateway): re-registro en desarrollo del gateway con su identidad existente" | Sí: registro del gateway, su secreto compartido en el almacén de secretos y su canal (`apps/web/src/lib/gateway-reregistro.ts`) | Arranque `base-nueva` (DP10; entra en D9 por D46) | Eliminar en F3 unidad 6, tras absorberlo |
| apps/web/scripts/ensure-dev-org.ts (`dev-org:ensure` en package.json) | 38f20aa, 2026-12-18, "feat(db): organización de desarrollo idempotente con la identidad del gateway" | Sí: organización con el id de gateway.json, pertenencia del propietario e instalación (`apps/web/src/lib/dev-org.ts`). No escribe el almacén de secretos ni canales | Arranque `base-nueva` (DP10; entra en D9 por D46) | Eliminar en F3 unidad 6. Quitar `dev-org:ensure` |
| scripts/db/merge-lid-conversations.mjs (133) | 38d9021, 2026-12-15, "feat(launcher): reinicio y copia de seguridad de WhatsApp desde el lanzador" | Sí: SQL directo sobre messages, conversations y contact_identities (escrituras en las líneas 73, 83, 88 y 94; transacción en la 118) | Identidad (§3.2): la fusión @lid→número pasa a la etapa de identidad (D48) | Eliminar en F3 unidad 6, cuando la prueba de identidad (§8, unidad 2) cubra la fusión |

Permanecen, con la razón (aquí se incluyen los 14 scripts que faltaban: D39 y la revisión del director):

| Ruta | Origen | Escribe | Razón |
|---|---|---|---|
| apps/gateway-baileys/scripts/one-off-identidad-org-canal.ts (57; existe) | 25f0399, 2026-12-19, "chore(gateway): confirma el trabajo en curso del gateway" | No la base de conversaciones; cambia gateway.json | No tocar. Es trabajo en curso del usuario según la misión, no de esta línea de trabajo |
| scripts/launcher/cuentas.sh | 06acc1d, 2026-12-19, trabajo en curso del usuario | Sí: 6 líneas de escritura (`tx.query` con UPDATE, INSERT y DELETE sobre account, user y session; líneas 173 a 187; el recuento sale del grep con los patrones tx.query, UPDATE, INSERT y DELETE) | Entra en D9 por D49 y se conserva como excepción de administración de cuentas (contraseñas y sesiones, no sincronización). Excepción confirmada por el director (D55); no se modifica en F2 |
| scripts/launcher/instalar.sh; scripts/launcher/pruebas-instalador.sh | 06acc1d (trabajo en curso del usuario) | No | No tocar |
| scripts/launcher/multichatgateway.sh | 7e77b39, 2026-12-02 | No | No tocar: anterior a la misión |
| scripts/launcher/copia-seguridad.sh; scripts/launcher/reiniciar-whatsapp.ts; scripts/launcher/comprobar-pglite.mjs | 38d9021, 2026-12-15 | No (comprobar-pglite: una consulta, no revisada a fondo) | No tocar: anteriores a la misión |
| apps/web/scripts/launcher-bootstrap.ts | 7e77b39, 2026-12-02 | Sí (createLiveContainer aplica migraciones) | No tocar: es el arranque del lanzador |
| scripts/setup-instance.ts; scripts/setup-keys.ts | 81f1112 (2026-11-06); ddfceb3 (2026-11-03) | — | No tocar: anteriores a la misión |
| apps/gateway-baileys/scripts/mostrar-qr.sh | d339865, 2026-12-19 | No (visor del QR) | Conservar: está fuera de D9 por no escribir en la base |
| packages/db/scripts/migrate.ts (29) | 9c4cd70, 2026-11-05 | Sí: DDL y migraciones (`migrateDatabase`) | Conservar (D39). Lo ejecuta el arranque (`scripts/launcher/multichatgateway.sh:308`). base-nueva usa la misma función de migración |
| packages/db/scripts/run-seed.ts (21) | 9c4cd70, 2026-11-05 | Sí: migraciones y fixtures (`seedFixtures`) | Conservar (D39) como herramienta de desarrollo. El pipeline de producción no lo usa y no se ejecuta sobre la base viva. base-nueva no lo llama: cargaría fixtures en las bases de la pasada y falsearía C1–C3 |
| apps/gateway-baileys/scripts/gateway-control.sh (383), con su test de 445 líneas | f47d4e1, 2026-12-18 | No (controla el proceso del gateway) | Conservar. Su cabecera lo declara dueño único del arranque. La pasada arranca y para el gateway solo con él |
| scripts/dev-local.sh (4) | 8288639, 2026-11-30 | No | Conservar: envoltorio de compatibilidad que llama al lanzador |
| scripts/check-strings-unused.ts (65) | 06acc1d, 2026-12-19 (trabajo en curso del usuario) | No (lee el código) | No tocar: no es nuestro y la pasada no lo usa |
| scripts/rotate-master-key.ts (180) | 3fc8d05, 2026-11-06 | Sí: vuelve a cifrar las filas de `secrets` con la clave nueva (por lotes, reanudable) | Entra en D9 por D49 y se conserva como excepción de seguridad (rotación de la clave maestra). La pasada no la invoca ni se ejecuta en una ventana. No se quita ni se sustituye; el director confirma la excepción (§10) |
| scripts/launcher/enviar-mensaje.sh (44) | 38d9021, 2026-12-15 | No la base: envía un mensaje real por WhatsApp (POST a /api/local/enviar) | Conservar. La pasada no lo usa. Solo sirve al E2E de C6 hacia el número de prueba de la misión; otro destino exige decisión humana |
| scripts/launcher/reiniciar-whatsapp.sh (39) | 38d9021, 2026-12-15 | No (controla el proceso) | Conservar. Si se usa durante una ventana de pasada, cuenta como reinicio manual (C10, §6) |
| scripts/launcher/gateway-servicio.sh (52) | 06acc1d, 2026-12-19 (trabajo en curso del usuario) | No | No tocar |
| scripts/launcher/install-desktop.sh (82) | 7e77b39, 2026-12-02 | No (accesos directos) | Conservar: anterior a la misión |
| scripts/launcher/install-gateway-service.sh (194) | 06acc1d, 2026-12-19 (trabajo en curso del usuario) | No (unidad de systemd) | No tocar |
| scripts/load/_guard.js (22) | d93145e, 2026-11-05 | No | Conservar: guarda de los scripts k6; solo acepta hosts locales (un destino remoto exige LOAD_ALLOW_REMOTE=1) |
| scripts/load/envios-concurrentes.js (38) | d93145e, 2026-11-05 | No la base directamente: POST HTTP de mensajes, solo con DATA_MODE=mock | Conservar. Fuera de la pasada y nunca contra la base viva ni contra las bases de la pasada |
| scripts/load/rafaga-entrante.js (43) | d93145e, 2026-11-05 | No la base directamente: POST HTTP de entrantes simulados, solo con DATA_MODE=mock | Conservar. Igual que el anterior |

Los tests y la interfaz de control (`apps/web/src/app/canales/gateway-control*.ts*`) no son scripts y quedan fuera de D9.

En la unidad 6 se eliminan también las entradas `names:export`, `names:normalize` y `dev-org:ensure` de los package.json, y los tests de los scripts eliminados.

---

## 6. Contador de intervenciones (C10)

Durante la ventana de la pasada se cuentan cuatro cosas:
1. **Acciones manuales sobre la base.** Cualquier acción humana que toque la base. Se registran con `pnpm --filter web pipeline intervencion --motivo "<texto>"`, que añade una línea al diario sin contenido de mensajes.
2. **Scripts fuera del pipeline.** Cualquier proceso distinto de la pasada que abra o escriba la base. La pasada toma un lock (`base.lock`, creación exclusiva) en el directorio de la base y registra cualquier apertura ajena. Al abrir y al cerrar la ventana compara un resumen de la base (conteos y hash por tabla). Una diferencia que el pipeline no explica cuenta como 1.
3. **Reinicios manuales de procesos.** La pasada muestrea PID y hora de arranque del gateway, la web y el navegador cada 30 segundos y en cada frontera de etapa. Un cambio cuenta como 1 reinicio, salvo los arranques y paradas que la propia pasada registra con su hora (su instancia web y el gateway con `gateway-control.sh`, §7): están previstos y no cuentan. Ningún otro proceso se reinicia desde la pasada.
4. **No cuentan** las acciones de la ventana de arranque (0–20 minutos de la misión). La ventana de la pasada empieza cuando la pasada escribe `ventana.json` con su inicio.

Dónde se guarda: `informe-pasada-N.json`, en el campo `intervenciones` con el desglose de 1, 2 y 3, más `ventana.inicio` y `ventana.fin`. El diario `diario-intervenciones.jsonl` (permisos 0600) queda en la carpeta de la pasada.

Valor esperado: **0**. Cualquier valor mayor que 0 marca la pasada como `valida: false` para C10.

---

## 7. Procedimiento de replay (D12, F4)

Precondiciones:
- **Pasada R (red viva).** Gateway vinculado. Token de control (D47): `apps/gateway-baileys/data/control-token`, con permisos 0600, ignorado por git y de 32 caracteres o más. `gateway-control.sh` lo exporta como `GATEWAY_CONTROL_TOKEN` si esa variable no está definida (`config.ts:153-156` la lee del entorno), y la pasada R lee el mismo fichero. El token no se imprime ni se commitea. Se implementa en la unidad 3 de F3 (§8).
- **Pasadas A y B (red grabada).** Gateway y web parados. PGlite es de un solo proceso (apps/web/scripts/normalizar-nombres.ts:8 y ensure-dev-org.ts:5).
- **Navegador.** Los dos diálogos leídos en F1 no son restricción, aviso ni cierre de sesión (D36). La regla de parada de §7.6 sigue vigente.

Variables: `CAP` es la carpeta viva de la captura y `REP` es `~/.cache/mcg-work/replay-20261219`. Todos los comandos llevan `export TMPDIR="$HOME/.cache/mcg-work/tmp"` (D31: /tmp es RAM). Las pasadas R, A y B van en serie: cada una levanta su instancia web en el puerto 8181 y la para antes de la siguiente (M8, RAM). El arranque y la parada del gateway se hacen solo con `gateway-control.sh`.

Nota: los comandos `pipeline` y `replay` son la interfaz objetivo de F3 (unidad 5). Hoy no existen.

### 7.1 Copia consistente (nunca la viva)

```bash
CAP=~/.local/share/multi_chat_gateway/captures-vinculacion-20261219/2026-12-19-primera-conexion
REP=~/.cache/mcg-work/replay-20261219
install -d -m 700 "$REP/captura"
head -c 16635011 "$CAP/eventos.jsonl" > "$REP/captura/eventos.jsonl"
chmod 600 "$REP/captura/eventos.jsonl"
test "$(sha256sum "$REP/captura/eventos.jsonl" | cut -c1-64)" = cb917cc8897d36f2173901898e0307045ad0a9e4e3c2a6f414251968445ec3c3
test "$(wc -l < "$REP/captura/eventos.jsonl")" = 2575
```

Prefijo fijo: 16.635.011 bytes, 2.575 líneas y sha256 `cb917cc8…`, comprobados con el manifest de las 11:21:48 (ese prefijo cuadra con su `countsByEvent`). La captura viva crece; la copia se toma siempre por el mismo prefijo fijo, nunca por el manifest vivo (H3).

### 7.2 Bases vacías (nunca la viva)

```bash
install -d -m 700 "$REP/identidad"
install -m 600 ~/Proyectos/multi_chat_gateway/apps/gateway-baileys/data/gateway.json "$REP/identidad/gateway.json"
cd ~/Proyectos/multi_chat_gateway
pnpm --filter web pipeline base-nueva --destino "$REP/base-A" --identidad "$REP/identidad/gateway.json"
pnpm --filter web pipeline base-nueva --destino "$REP/base-B" --identidad "$REP/identidad/gateway.json"
```

`gateway.json` contiene secretos: se copia con permisos 0600 y no se imprime. `base-nueva` aplica las migraciones (`migrate.ts`, D39) y hace lo que hoy hacen dos piezas de la librería: `asegurarOrganizacionDesarrollo` (organización con el id de gateway.json, propietario e instalación; `apps/web/src/lib/dev-org.ts`) y `reregistrarGatewayDesarrollo` (gateway, su secreto compartido y su canal; `apps/web/src/lib/gateway-reregistro.ts`). No crea conversaciones y no llama a `run-seed.ts`: esas bases no llevan fixtures. Absorbe `ensure-dev-org.ts` y `reregistrar-gateway.ts` (DP10). Las bases de la pasada son nuevas y no resetean la viva, así que no contradicen D21; si la viva se resetea, D21 conserva gateways, secrets, memberships, installation y app_settings.

El gateway de la pasada empieza con un store SQLite vacío en `$REP/gw-A/history.sqlite` (y `gw-B`, `gw-R`).

### 7.3 Pasada R (red viva; gateway vinculado; genera red.jsonl)

```bash
pnpm --filter gateway-baileys replay -- \
  --captura "$REP/captura/eventos.jsonl" \
  --gw-store "$REP/gw-R/history.sqlite" \
  --web http://127.0.0.1:8181 \
  --red viva --diario-red "$REP/red.jsonl" \
  --corte 2026-12-18T00:00:00-05:00 \
  --informe "$REP/informe-R.json"
```

La web apunta a la base de la pasada (`$REP/base-R`) en el puerto 8181. Esta pasada es la única con red viva: usa los bloques ON_DEMAND de la captura para las peticiones que emparejan (D38) y pide en vivo lo que la captura no contiene (medios, reenvíos y peticiones de historial sin bloque). Cada respuesta se graba en `red.jsonl` con su emparejamiento. Necesita el token de control (D47, `data/control-token`); sin él, la pasada R no puede pedir red y el informe lo declara. El arranque exacto de la instancia web se fija en F3.

### 7.4 Pasadas A y B (red grabada; base vacía cada una)

```bash
pnpm --filter gateway-baileys replay -- \
  --captura "$REP/captura/eventos.jsonl" \
  --gw-store "$REP/gw-A/history.sqlite" \
  --web http://127.0.0.1:8181 \
  --red grabada --diario-red "$REP/red.jsonl" \
  --corte 2026-12-18T00:00:00-05:00 \
  --informe "$REP/informe-A.json"
```

La pasada B es igual, con `base-B`, `gw-B` e `informe-B.json`. A y B van en serie: A para su instancia web en 8181 antes de arrancar B (M8). Cada pasada arranca con base vacía y la entrada es la misma copia. La red tiene dos fuentes: los bloques ON_DEMAND de `captura/eventos.jsonl` (D38) y `red.jsonl` (medios, reenvíos y lo que R pidió en vivo). Si una petición no encuentra bloque ni registro, el chat queda `pendiente_de_red` y el informe lo cuenta.

### 7.5 Comparación de C1 (solo lectura)

```bash
pnpm --filter web pipeline comparar --a "$REP/base-A" --b "$REP/base-B" --corte 2026-12-18T00:00:00-05:00
```

- Se calcula un hash sha256 por tabla sobre la proyección por clave natural (§3), ordenada por clave. No entran ids ni columnas de inserción. Forma de la consulta: `SELECT encode(sha256(convert_to(string_agg(t::text, E'\n' ORDER BY clave), 'UTF8')), 'hex') FROM (SELECT <clave>, <columnas de negocio> FROM <tabla>) t;`.
- Los mensajes se comparan dos veces: todos, y solo los de marca anterior al corte (conjunto de C3 y C9).
- Criterio: hash idéntico en cada tabla, e informes A y B iguales salvo tiempos.

### 7.6 Comparación con WhatsApp Web (solo lectura: D6, D7, D44 y D45)

D6: el navegador solo lee. Las exportaciones del teléfono de D6 no aplican, porque el usuario no las aporta. D44 retira la regla de no hacer scroll masivo (parte de D7): el scroll solo obtiene el número de la lista y no afecta a WhatsApp. Se mantienen el ritmo humano (pausas entre desplazamientos) y la lectura sin envíos masivos. **C2 se verifica con la lista completa (D45).** Su resultado lo mide la fase 4; F2 no lo declara.

Conexión: `chromium.connectOverCDP('http://127.0.0.1:9223')`. Nunca `browser.close()` ni `context.close()` (navegador-lista §1).

Selectores del informe `~/.cache/mcg-work/informes/navegador-lista-20261219.md` (existe; §2 y §7):
- Desplazamiento: `#pane-side`, 453 px por paso, con pausas de 1,5 a 3 segundos (D45). Sin tope de pasos (D44). La primera vista tiene 7 filas (diagnóstico F1, apartado c).
- Filas: `[data-testid="chat-list"] [role="row"]`. Hora: `[data-testid="chat-list-timestamp"]`, solo como contraste de consistencia, no para ordenar.
- Fijado, silenciado y no leído: etiquetas de icono en español (`aria`), no `data-icon`.

Procedimiento:
1. **Chats (C2, D45).** Se recorre el contenedor `#pane-side` en solo lectura, con pasos de 453 px y pausas de 1,5 a 3 s, hasta que dos desplazamientos seguidos no traen filas nuevas y el final de la lista está alcanzado (D52). Sin tope de pasos. Cada fila (nombre, hora y posición) se compara con la base por identificador canónico, y cada diferencia queda explicada o inexplicada. Una diferencia explicada lleva una causa de la lista cerrada: `despues_de_captura`, `fuera_de_corte`, `lid_sin_mapeo`, `grupo_sin_nombre`, `sin_ancla_valida`. Una inexplicada se investiga; no se corrige a mano. La hora solo sirve de contraste.
2. **Orden (C8).** Comparar las primeras 50 posiciones del DOM con las conversaciones ordenadas por `coalesce(lastMessageAt, createdAt)` descendente y `id` descendente. Las etiquetas de hora no se usan para ordenar: navegador-lista verificó 24 filas distintas tras 2 desplazamientos de 453 px, con 2 excepciones sin causa (posiciones 15→16 y 21→22). El total de filas no está medido; lo mide F4 con la lista completa (D45).
3. **Mensajes (C3 y C9).** Muestra de 5 chats sin no leídos (DP12); C3 y C9 solo tienen esta muestra (M10). Abrir un chat marca sus mensajes como leídos, algo que ven sus contactos (D45); por eso la muestra no se amplía. En cada chat se leen los mensajes visibles y se comparan por (sentido, marca al minuto, sha256 del texto normalizado). El texto no sale del fichero de trabajo, que tiene permisos 0600.
4. **Parada (regla de la misión).** Si aparece un diálogo modal (`role="dialog"`, `aria-modal="true"`) o un texto de restricción, aviso o cierre de sesión (clasificación de navegador-lista §5), el procedimiento se para y se registra. No se reintenta ese día.

Salida: `informe-wa.json` con conteos y marcadores (CHAT_1, MSG_1), y el recuento de filas de la lista comparadas en C2, con la causa o la marca de inexplicada de cada diferencia. Sin nombres, teléfonos, JIDs ni texto.

### 7.7 Final de sesión
Los chats que quedan en `pendiente_de_red` no se dan por esperados: el historial no llega solo (D37, D38). Si el gateway sigue vinculado y el token de control está en su fichero (D47), la pasada R pide en vivo los intervalos de esos chats, los graba en `red.jsonl` y se repiten A y B. Sin token (D47), o si la red no devuelve bloque, el chat queda `pendiente_de_red` en el informe, no cuenta como completo y se declara No verificado. Al final se repite 7.6 (F4.4) con la lista completa de C2 (D45).

---

## 8. Plan TDD para F3

Comandos. Todos con `--maxWorkers=2`, con los nombres de package.json:
- gateway-baileys: `pnpm --filter gateway-baileys test -- --maxWorkers=2 <ruta>`
- @agency/core: `pnpm --filter @agency/core test -- --maxWorkers=2 <ruta>`
- @agency/db: `pnpm --filter @agency/db test -- --maxWorkers=2 <ruta>`. Contrato pg: `pnpm --filter @agency/db test:pg -- --maxWorkers=2`
- web (unidades de lógica): `pnpm --filter web test:unit -- --maxWorkers=2 <ruta>`. El `test` de web es Playwright y no se usa aquí.

En cada unidad, el primer caso debe fallar hoy por la causa indicada. Después se implementa hasta verde.

### Unidad 1 · Medios uniformes
- **Pruebas:** apps/gateway-baileys/test/media.test.ts (existente) y apps/gateway-baileys/test/medios-uniformes.test.ts (nuevo).
- **Rojo primero:** `un medio sin URL pide reenvío antes de cerrarse`. Aserción: `requestPlaceholderResend` llamado una vez y `unavailableReason` dentro de {telefono_no_responde, telefono_sin_medio}. Hoy service.ts:778-781 cierra con sin_url_en_historial sin reenvío.
- **Otros rojos:** `sin respuesta del teléfono da telefono_no_responde` (service.ts:812); `ptvMessage con URL es medio` (mapper.ts:139-146); `demasiado_grande pide reenvío y, si falla, da error_descarga_persistente con detalle demasiado_grande` (service.ts:815-818; D51); `sin mediaKey pide reenvío` (transición nueva, M3); `un medio en en_espera_infra más de 60 minutos pasa a pidiendo_reenvio con detalle infra_agotada` (tope de I-F1 y I-F2; hoy no existe).
- **Verde (guarda):** `un medio citado en quotedMessage no genera descarga`.
- **Producción:** service.ts (mediaStep 766-847; requestResend 873-898; handleFailure 997-1023; publicarMedioFallido 1029-1036); mapper.ts (71-73, 139-160, 230); store.ts (contadores); config.ts (cuota de reenvíos).
- **Comando:** `pnpm --filter gateway-baileys test -- --maxWorkers=2 test/medios-uniformes.test.ts test/media.test.ts`

### Unidad 2 · Nombres como etapa
- **Pruebas:** packages/core/test/nombres-etapa.test.ts (nuevo); packages/db/test/nombres-etapa.test.ts (nuevo); existentes apps/gateway-baileys/test/contact-names.test.ts, apps/gateway-baileys/test/identity.test.ts, apps/web/src/lib/history/ingesta-nombres.test.ts y apps/web/src/lib/nombres/normalizar-nombres.test.ts.
- **Rojo primero:** `un nombre real nunca se sustituye por uno provisional, en cualquier orden de llegada`. Aserción: aplicar [real, provisional] y [provisional, real] da el mismo resultado, que es el real. Hoy repositories.ts:709-725 escribe "" sobre un real (AC7).
- **Otros rojos:** `un texto con forma de teléfono no es nombre real` (esNombreReal lo rechaza; hoy packages/core/src/identity.ts:66-74 lo acepta); `el nombre de chat y el de contacto usan la misma regla` (hoy contact-completion.ts:26 gana el primero y repositories.ts:180 el último).
- **Producción:** packages/core/src/identity.ts (esNombreReal nuevo); apps/gateway-baileys/src/history/contact-names.ts; apps/gateway-baileys/src/history/service.ts:627-633 (chatNameOf); packages/core/src/use-cases/contact-completion.ts; packages/db/src/repositories.ts (contactos 709-727; chat 174-180); packages/db/src/nombre-whatsapp.ts; apps/web/src/lib/contacto-nombre.ts.
- **Comandos:** `pnpm --filter @agency/core test -- --maxWorkers=2 test/nombres-etapa.test.ts` y `pnpm --filter @agency/db test -- --maxWorkers=2 test/nombres-etapa.test.ts`
- **Identidad (D48, etapa b):** prueba nueva packages/core/test/identidad-fusion.test.ts. **Rojo primero:** `un número con dos @lid se fusiona en un solo chat y no quedan pares @lid/número duplicados (C7)`. La prueba falla al importar hasta que exista la etapa. Aserción: tras aplicar los mapeos de §1.2 a una base vacía, `contact_identities` no tiene pares duplicados y los chats y mensajes del @lid quedan en el identificador canónico. Hoy la fusión la hace `scripts/db/merge-lid-conversations.mjs` (escrituras en las líneas 73, 83, 88 y 94; transacción en la 118), que se elimina en la unidad 6 cuando esta prueba pase.

### Unidad 3 · Historial sin atajos y unidad del cursor
- **Pruebas:** apps/gateway-baileys/test/cursor-unidad.test.ts y apps/gateway-baileys/test/emparejamiento-on-demand.test.ts (nuevos); existentes backfill-ancla.test.ts, backfill-cursor-propio.test.ts, status-filter.test.ts y service.test.ts.
- **Rojo primero:** `la unidad del cursor es segundos sin depender de la configuración`. Aserción: `config.cursorUnit` no existe o vale "s". Hoy config.ts:141 vale "ms" por defecto mientras service.ts:575 usa "s": la opción da una información falsa.
- **Otros rojos:** `una marca en milisegundos no mueve el cursor` (aserción: oldestTs sin cambio y motivo timestamp_invalido; hoy mapper.ts:71-73 acepta cualquier valor); `un chat sin entrante se recorre desde su mensaje propio sin script` (hoy service.ts:435 solo ancla entrantes); `un chat sin ancla no queda complete` (hoy service.ts:557-561); `una respuesta no vacía que no avanza deja partial` (hoy service.ts:610-616).
- **Rojo primero (D38):** `una petición solo se empareja con un bloque ON_DEMAND del mismo chat que contiene mensajes anteriores al ancla`. Aserción: con un bloque de otro chat, o con solo mensajes posteriores al ancla, el emparejamiento devuelve `sin_bloque_on_demand`; con un bloque del mismo chat que tiene un mensaje < t_a y ninguno > t_a, devuelve ese bloque, y el mismo bloque no se usa dos veces. Hoy el emparejamiento no existe (rojo por importación).
- **Rojo (D38):** `sin bloque ON_DEMAND, el chat queda pendiente_de_red y no complete`. Aserción: estado `pendiente_de_red` con motivo `sin_bloque_on_demand`, y ningún estado `complete`.
- **Configuración (B4):** `GATEWAY_HISTORY_CURSOR_UNIT` (config.ts:141) no tiene efecto: service.ts:575 fija "s". Rojo: `la variable GATEWAY_HISTORY_CURSOR_UNIT no existe en la configuración`. Se quita de config.ts:57 y :141 y de apps/gateway-baileys/test/helpers.ts:26.
- **Verde (guarda):** `fetchOlder recibe el cursor en segundos, igual que la marca del ancla`.
- **Token de control (D47):** prueba nueva apps/gateway-baileys/test/control-token.test.ts y la existente control-server.test.ts:35 (sin token configurado, 503). **Rojo primero:** con `data/control-token` (0600, 32 caracteres o más) y cabecera `Authorization: Bearer` válida, la ruta de control no devuelve 503. Hoy config.ts:153-156 solo lee el entorno. La autenticación no se quita: sin fichero, la ruta sigue en 503. Producción: config.ts:41 y 153-156, server.ts:14 y gateway-control.sh (exporta `GATEWAY_CONTROL_TOKEN` si la variable no está definida).
- **Producción:** apps/gateway-baileys/src/history/emparejamiento.ts (nuevo, función pura); service.ts (433-447, 546-616); mapper.ts (71-73, rango); socket.ts (371-375: comentario que dice milisegundos y nombre del parámetro `oldestTsMs`); config.ts (57 y 141); apps/gateway-baileys/test/helpers.ts:26 (`cursorUnit: "ms"`); store.ts (motivo en history_chats).
- **Comando:** `pnpm --filter gateway-baileys test -- --maxWorkers=2 test/cursor-unidad.test.ts test/emparejamiento-on-demand.test.ts test/backfill-ancla.test.ts test/backfill-cursor-propio.test.ts`

### Unidad 4 · Corrección del orden mediante el pipeline
- **Pruebas:** packages/core/test/history-ingest.test.ts (la aserción de la línea 207 pasa al contrato nuevo); packages/core/test/historical-ingest.test.ts (línea 64); packages/db/test/last-message-at.test.ts (ampliar); packages/db/test/history-repo.pg.test.ts; packages/core/test/pipeline-orden.test.ts (nuevo); apps/web/src/lib/inbox-view.test.ts (existente).
- **Rojo primero:** `el historial avanza lastMessageAt al máximo occurredAt sin tocar unread, lastInboundAt ni automode` (history-ingest.test.ts). Hoy planHistoryInTx (history.ts:122-232) no escribe lastMessageAt.
- **Otros rojos:** `advanceLastMessageAt sube al máximo y no toca version` (método nuevo: hoy no existe); `una conversación sin lastMessageAt se ordena por createdAt y no al final` (inbox-view.ts:181 con `?? 0`); `la etapa de orden deja lastMessageAt = máx(occurredAt) en todos los chats` (pipeline-orden.test.ts).
- **Producción:** packages/core/src/use-cases/history.ts (tras `tx.messages.save`, línea 213); packages/db/src/repositories.ts (`advanceLastMessageAt` nuevo; orden 110-122); packages/db/src/history-repo.ts (SQL de la línea 209, reutilizado); packages/core/test/fakes.ts y packages/core/test/repository-contract.ts (método nuevo); apps/web/src/lib/inbox-view.ts (180-181).
- **Comandos:**
  - `pnpm --filter @agency/core test -- --maxWorkers=2 test/history-ingest.test.ts test/historical-ingest.test.ts test/pipeline-orden.test.ts`
  - `pnpm --filter @agency/db test -- --maxWorkers=2 test/last-message-at.test.ts`
  - `pnpm --filter @agency/db test:pg -- --maxWorkers=2` (si el contrato pg necesita el contenedor de Postgres, se pospone: `db:up` consume RAM. El mismo caso se cubre con PGlite)
  - `pnpm --filter web test:unit -- --maxWorkers=2 src/lib/inbox-view.test.ts`

### Unidad 5 · Informe automático con contador de intervenciones
- **Pruebas:** packages/core/test/pipeline-informe.test.ts (nuevo).
- **Rojo primero:** `cada intervención del diario dentro de la ventana cuenta, ninguna fuera`. Hoy el módulo no existe, así que falla al importar.
- **Otros rojos:** `un reinicio de proceso durante la ventana cuenta como intervención`; `las acciones de la ventana de arranque no cuentan`; `intervenciones mayores que cero marcan la pasada como no válida`; `el informe incluye hash por tabla y descartes por motivo`.
- **Producción nueva:** packages/core/src/pipeline/ (registro de etapas, informe.ts, intervenciones.ts); apps/gateway-baileys/src/history/replay.ts (runner de red viva y grabada); apps/web/src/lib/pipeline/cli.ts (base-nueva, comparar, intervencion); script `pipeline` en apps/web/package.json y `replay` en apps/gateway-baileys/package.json.
- **Comando:** `pnpm --filter @agency/core test -- --maxWorkers=2 test/pipeline-informe.test.ts`

### Unidad 6 · Eliminación de scripts de un solo uso
- **Pruebas:** packages/core/test/pipeline-sin-escrituras-externas.test.ts (nuevo).
- **Rojo primero:** `ningún script fuera del pipeline escribe en la base`. La prueba recorre scripts/ y apps/*/scripts/ buscando imports de escritura (@agency/db, createLiveContainer, SQL de escritura) y el acceso al almacén SQLite del gateway (`history/store.ts`, `HistoryStore`). Tiene una lista de excepciones explícita, cada una con su razón: el arranque del lanzador (launcher-bootstrap.ts, D49), la administración de cuentas (cuentas.sh, D49; decisión del director), la seguridad (rotate-master-key.ts) y lo que se conserva por D39 (migrate.ts, run-seed.ts). merge-lid-conversations.mjs no aparece en la lista: se elimina cuando pase la prueba de identidad de la unidad 2 (D48). El número de ficheros que falla hoy se fija al escribir la prueba (rojo primero); aquí no se afirma porque no se ha ejecutado.
- **Eliminar:** los 9 ficheros de la tabla principal de §5 (reencolar-medios.ts, encolar-backfill.ts, encolar-backfill-propio.ts, normalizar-nombres.ts, exportar-nombres-gateway.ts, reregistrar-gateway.ts, ensure-dev-org.ts, merge-lid-conversations.mjs cuando pase la prueba de identidad, y reiniciar-conversaciones.mjs, este último al terminar F3 según D28). Con sus tests: apps/gateway-baileys/test/encolar-backfill.test.ts, encolar-backfill-propio.test.ts y reencolar-medios.test.ts; apps/web/src/lib/nombres/normalizar-nombres.test.ts; y export-gateway.test.ts si queda sin uso.
- **Package.json:** quitar `names:export`, `names:normalize` y `dev-org:ensure`.
- **Comando:** `pnpm --filter @agency/core test -- --maxWorkers=2 test/pipeline-sin-escrituras-externas.test.ts`

---

## 9. Trazabilidad C1–C10

| Criterio | Mecanismo del diseño | Verificación | Estado hoy (cifra o causa) |
|---|---|---|---|
| C1 Replay idéntico | Etapas idempotentes (P1); claves naturales (§3); red grabada (DP8) con los bloques ON_DEMAND (D38); COUNT en lugar de incrementos (I-F6); seq por orden (§2.2) | F4 §7.5: hash igual en cada tabla entre A y B; informes A y B iguales | Sin medir. Hoy los contadores se incrementan (service.ts:845-854) |
| C2 Chats iguales a WhatsApp Web | Identidad canónica (§3.2); chats con ancla y motivo (§2.1); `sin_ancla_valida` y `pendiente_de_red` explícitos | F4 §7.6 (D45): lista completa de `#pane-side`; cada fila comparada por identificador canónico; cada diferencia explicada o inexplicada | 515 chats distintos en la captura; 11 sin mensajes; 2 @lid con mensajes fuera de la lista; 295 sin ancla válida (284 solo propios y 11 sin mensajes; §10.1, orden 12); con el código actual, los 284 solo propios quedan complete sin recorrer (AC5) |
| C3 Sin duplicados | Dedupe por (canal, providerMessageId) (§2.2, I-M1) | F3 unidad 4 (dedupe); F4 §7.6: muestra de 5 chats sin no leídos (M10; abrir un chat marca leídos, D45) | 19.939 ocurrencias → 17.508 claves; 2.431 duplicados |
| C4 Medios con estado final | Máquina §2.3 (I-F1, I-F2, I-F3) | F4 pasada R: disponible más no_disponible = 4.117; reenvio_intentado en todo no_disponible | Hoy: sin URL y fuera de retención cierran sin reenvío (AC1, AC2); errores sin tope (AC4) |
| C5 Nombres | DP2, DP3, I-N1 | F3 unidad 2; F4: provisionales con nombre real = 0 | 1.238 de 1.643 identificadores con nombre real; 4 @lid sin nombre ni número |
| C6 E2E | Fuera del diseño de F2 | F5: 2 + 2 mensajes, latencia medida, duplicados 0 | Pendiente de F5 |
| C7 Estados, duplicados @lid/número, errores graves | D4 en (b) (`estados_descartados`); fusión por número (§3.2); `errores_graves` en el informe (§3.8) | Prefijo: 0 estados. Métrica de la base final (C7, M5): pares @lid/número duplicados = 0, consulta de solo lectura sobre `contact_identities` tras la pasada R (F4); errores_graves = 0 en el informe | 0 estados en la captura (la regla se verifica por prueba, no por datos); 8 números con dos @lid |
| C8 Orden de la bandeja | lastMessageAt por (g), sin corte (DP1, §4.4); orden por coalesce (§3.7) | F3 unidad 4; F4 §7.6: primeras 50 por posición del DOM | Hoy 501 de 504 con last_message_at NULL (diagnóstico) |
| C9 Orden de mensajes | seq por (occurredAt, providerMessageId) al cierre (§2.2) | F3 unidad 4 (pipeline-orden); F4 §7.6: muestra de 5 chats sin no leídos (M10; abrir un chat marca leídos, D45) | Hoy seq sigue el orden de llegada hasta el cierre de lote (history.ts:475) |
| C10 Cero intervenciones | Contador de §6, con cuatro componentes | F4 y F5: intervenciones = 0 en el informe | Pendiente: el contador no existe todavía |

---

## 10. Cierre: tres columnas

### Verificado (con cifra)

Claves de fuente: [M] manifiesto de la captura (11:21:48); [P] recálculo sobre el prefijo fijo de 2.575 líneas, con los comandos de §10.1 (2026-12-20); [D8] diagnóstico D8 (`~/.cache/mcg-work/informes/diagnostico-d8-20261219.md`), citado tal cual; [N] informe `navegador-lista-20261219.md`; [R] registro del director (`docs/decisiones-director.md`); [C] código o git, con ruta y línea; [V] medición del fichero vivo a las 14:21 del 2026-12-19. Las cifras [P] coinciden con el recálculo.
- [C] Commit base 924da2a; HEAD 06aaf14 el 2026-12-20. Entre e3ffae3 y 06aaf14 no cambió ningún fichero de código citado (§10.1, orden 11). Corte D5: epoch 1797570000 = 2026-12-18 00:00 en America/Bogota (= 2026-12-18T05:00:00Z) [C] (§10.1, orden 11).
- [M][P] Captura, prefijo fijo: 2.575 líneas y 15 tipos de evento, que cuadran con `countsByEvent` del manifest de las 11:21:48. Bytes (16.635.011) y sha256 (`cb917cc8…`) coinciden con el prefijo (§10.1, órdenes 1 y 2).
- [P] Mensajes: 19.939 ocurrencias (551 de `messages.upsert`, 18.202 de historial de nivel superior y 1.186 embebidas) → 17.508 claves; 2.431 duplicados (1.245 repetidos dentro del historial y 1.186 embebidas); 0 mensajes de `messages.upsert` con equivalente en el historial; 0 embebidas sin equivalente de nivel superior (§10.1, orden 6).
- [P] Medios propios: 4.117 (4.116 con URL; el otro no tiene URL ni miniatura; 1 sin mediaKey); 290 medios citados en `quotedMessage`, que no generan descarga (§10.1, orden 4).
- [P] Chats: 515 distintos en la captura (101 individuales, 399 @lid, 15 grupos; 1.211 entradas en total); 504 con mensajes, más 2 @lid con mensajes fuera de la lista; 222 con entrante; 284 solo propios; 11 sin mensajes (§10.1, órdenes 4 y 7).
- [P] Chats sin ancla válida (D50): 295 de los 517 identificadores (515 de la lista y 2 @lid fuera de ella) no tienen ningún mensaje recibido con marca válida: 284 solo propios y 11 sin mensajes. Los 222 con entrante tienen todos marca válida, así que ninguno queda fuera por marca. Cifra de §10.1, orden 12, sobre el prefijo; la regla es service.ts:424-431 [C].
- [P] Estados status@broadcast: 0 líneas en el prefijo; ptvMessage: 0 (§10.1, orden 10). [V] El fichero vivo tenía 22 líneas con ese identificador a las 14:21 del 2026-12-19; el número crece y no es una cifra del diseño.
- [P] Nombres (§10.1, orden 9): 1.643 identificadores (1.227 individuales, 401 @lid, 15 grupos); 1.238 con nombre real; 405 sin (34 individuales y 371 @lid); de los 401 @lid, 30 tienen nombre real y 369 tienen mapeo; de los 371 @lid sin nombre, 367 tienen número y 4 no tienen ni nombre ni número.
- [P] Identidad: 3.462 registros de mapeo en tres fuentes (`lid-mapping.update`, `lidPnMappings` del historial y contactos con lid y número; §3.2); 1.312 @lid distintos (369 de ellos en el universo de 401 @lid); 1.303 números; 0 @lid con dos números; 8 números con dos @lid (riesgo de duplicado, C7) (§10.1, orden 8).
- [C] Código verificado: service.ts 347-356, 424-431, 433-447, 557-616, 627-633, 766-898, 997-1036; config.ts 129-156; socket.ts 220-285, 371-385; history.ts 122-232, 284, 309, 437-475; history-repo.ts 191-215; repositories.ts 110-122, 174-180, 709-727; inbox-view.ts 180-181; contact-completion.ts:26; packages/core/src/identity.ts 66-74; mapper.ts 71-73, 80-85, 139-160, 230-231; messaging.ts 153, 367, 426.
- [C] Contrato de test: `packages/db/test/history-contract.ts` llama a `upsertHistoryMessage` (corrige el diagnóstico D8).
- [C] Scripts: los 9 de la tabla principal de §5 existen, con altas y commits comprobados con git log (incluye merge-lid-conversations.mjs, D48). `one-off-identidad-org-canal.ts` existe (57 líneas, commit 25f0399). Los 14 scripts que faltaban (migrate.ts y run-seed.ts, con alta en 9c4cd70, y las 12 filas nuevas de §5) existen; línea, alta y decisión están comprobadas.
- [D8][N] Cifras del diagnóstico D8 citadas tal cual (§4.2). `navegador-lista-20261219.md` existe (9.148 bytes) y sus selectores se usan en §7.6.
- [P][R] Historial de la vinculación (D37, corregida por D38): 483 registros messaging-history.set; syncType 0:1, 1:1, 3:2, 4:1, 5:1 y 6:477; los 477 de syncType 6 (ON_DEMAND) tienen `peerDataRequestSessionId` no nulo (§1.2, §10.1, orden 3).
- [P] Bloques ON_DEMAND: 477 registros; 9.563 mensajes de nivel superior en 467 de ellos (10 sin mensajes de nivel superior); 467 mensajes embebidos en chats (§1.2, §10.1, orden 5).
- [R] Primera vista de la lista de WhatsApp Web: 7 filas visibles sin desplazar (diagnóstico F1, apartado c; D45).
- [R] Diálogos de WhatsApp Web: se leyeron dos por CDP sin pulsar nada (anuncio de llamadas y permiso de notificaciones); ninguno es restricción, aviso ni cierre de sesión (D36, 11:21). Pendiente resuelto.
- [R] C3 y C9: muestra de 5 chats sin no leídos (DP12). Abrir un chat marca sus mensajes como leídos (D45).

### Criterios C1–C10: estado y fuente de medida

| Criterio | Estado | Fuente de medida |
|---|---|---|
| C1 Replay idéntico | Pendiente de medir en F4 | F4 §7.5: hash por tabla de las bases A y B, e informes A y B iguales |
| C2 Chats iguales a WhatsApp Web | Pendiente de medir en F4 (lista completa, D45) | F4 §7.6: lista completa de `#pane-side` en solo lectura, con la parada de D52, comparada con la base final (§7.7) |
| C3 Sin duplicados | Pendiente de medir en F4 (base final). Prefijo [P]: 19.939 ocurrencias y 17.508 claves | Base final: duplicados por (canal, providerMessageId) (I-M1); muestra de 5 chats (§7.6, DP12) |
| C4 Medios con estado final | Pendiente de medir en F4. Prefijo [P]: 4.117 medios propios | Pasada R: disponibles más no disponibles igual a los medios propios; `reenvio_intentado` en cada `no_disponible` (I-F2), desde el informe de medios |
| C5 Nombres | Pendiente de medir en F3 (unidad 2) y en F4. Prefijo [P]: 1.238 de 1.643 con nombre real | Base final: provisionales con nombre real = 0 (consulta de solo lectura sobre contactos y chats) |
| C6 E2E | Pendiente de F5. Pendiente humano: responder en el teléfono | F5: 2 + 2 mensajes con el número de prueba (D44), latencia y duplicados = 0 |
| C7 Estados, duplicados @lid/número, errores graves | Pendiente de medir en F4. Prefijo [P]: 0 estados; 8 números con dos @lid | Base final: pares @lid/número duplicados = 0 (consulta de solo lectura sobre `contact_identities`); `errores_graves` = 0 en el informe (M5) |
| C8 Orden de la bandeja | Pendiente de medir en F4. Hoy: 501 de 504 chats con `last_message_at` NULL [D8] | §7.6, paso 2: primeras 50 posiciones del DOM frente a la base ordenada por `coalesce(lastMessageAt, createdAt)` (solo lectura) |
| C9 Orden de mensajes | Pendiente de medir en F4 | Base final: I-M2 en todas las conversaciones (consulta de solo lectura); muestra de 5 chats para el orden visible (§7.6, DP12) |
| C10 Cero intervenciones | Pendiente de medir en F4 y F5 | Campo `intervenciones` de `informe-pasada-N.json` y diario de §6 |

### No verificado (con motivo)
- El pipeline no se ha ejecutado. No se ejecutaron tests ni builds: el encargo de esta fase es de diseño y solo lectura. D11 limita los hilos a dos (`--maxWorkers=2`); no prohíbe las pruebas.
- Unidad y efecto del cursor en WhatsApp: la medición "1–2 frente a 47–50" (service.ts:573-574) no tiene informe. Se repite en F4 (D27).
- Efecto de abrir chats: D45 registra que los contactos ven los mensajes marcados como leídos. La apertura se limita a 5 chats sin no leídos (DP12); el efecto acumulado en la cuenta no se ha medido.
- Apertura concurrente de PGlite: el lock de §6 es una convención hasta comprobar que la base no admite otro proceso.
- Si los 477 bloques ON_DEMAND emparejan todas las peticiones del pipeline nuevo (depende de anclas y cursores nuevos): se mide en F4 con el conteo de `pendiente_de_red` y de `sin_bloque_on_demand` (D38).
- Token de control (D47): la fuente queda fijada en `data/control-token`, pero la implementación (unidad 3 de F3) y su prueba todavía no existen. No bloquea el diseño.
- Efecto real de la regla de ancla propia (D50) en la pasada: el recuento de `sin_ancla_valida` es del prefijo (§10.1, orden 12); cuántos chats cambian de estado con las anclas nuevas se mide en F4.
- Autenticación de la ruta de eventos (`apps/web/src/app/api/gateway/events/route.ts`): no leída. DP7 supone las credenciales del gateway; confirmar en F3.
- ptvMessage: 0 en la captura. Se verifica solo con prueba unitaria.
- status@broadcast: 0 en el prefijo; la captura viva tiene 22 líneas fuera del prefijo (medido a las 14:21, D37 citaba 2). La regla se verifica solo con prueba unitaria.
- Cuota de reenvíos (10 por minuto): propuesta sin medir.
- Eventos no procesados por el gateway (chats.update, messages.update, messages.delete, labels.*, settings.update, messaging-history.status, chats.lock, connection.update, creds.update): el mecanismo que los escribe en la captura no está leído en detalle (raw-capture-session.ts:148, :327). No alimentan el pipeline.
- Ediciones y borrados (messages.update, messages.delete): fuera de C1–C10. F3 decide si se incluyen.
- Vitest: `--maxWorkers=2` no está comprobado en la versión instalada (no se ejecutaron tests).
- Contrato pg: no comprobado si necesita el contenedor de Postgres (`db:up`, con consumo de RAM).
- Mensajes posteriores al corte (589) y chats sin mensajes (11 de la lista, más 2 @lid con mensajes fuera de la lista): causas en WhatsApp no comprobadas.
- Los 4 @lid sin nombre ni número: no se busca su número fuera de la captura.
- Pares @lid/número duplicados en la base final (C7, M5): no medido todavía; se mide en F4.
- Cifras de §10: recalculadas el 2026-12-20 sobre el prefijo (§10.1). Coinciden con el censo previo, salvo chats sin mensajes: 11 de la lista y 2 @lid fuera de ella, no 9.

### Pendiente humano
- "Responder en el teléfono los mensajes de prueba (C6)." No bloqueante; aplica en F5.
- "Decidir sobre la captura de primera conexión: cerrarla o no (D12)." No bloqueante.

Decisiones del director (no son acciones humanas):
- D46 aplicada: `reregistrar-gateway.ts` y `ensure-dev-org.ts` entran en D9 (§5); su lógica pasa a `base-nueva` y los dos scripts se eliminan en la unidad 6.
- D47 aplicada: fuente del token de control en `data/control-token` (§7); la implementación va en la unidad 3 de F3 (§8).
- D48 aplicada: `merge-lid-conversations.mjs` entra en D9 (§5) y se elimina en la unidad 6 cuando pase la prueba de identidad (§8, unidad 2).
- D49 aplicada: criterio de D9 en §5. Confirmadas por D55 las excepciones de `cuentas.sh` y `rotate-master-key.ts`. Los cuatro scripts de la lista de la misión que no escriben la base se eliminan en la unidad 6 (D54).
- Revisión: aceptada por el director con D53 (comprobación directa de cada punto, sin tercera revisión independiente). El commit lo hace el director.

### Decisiones usadas (registro del director)
- D38 (14:17): replay con bloques ON_DEMAND. Una petición se empareja con un bloque ON_DEMAND del mismo chat que tiene mensajes anteriores a su ancla, y cada bloque se usa una vez; sin bloque, el chat queda `pendiente_de_red` (§2.1, §7.3, §7.7, §8 unidad 3).
- D39 (14:17): `migrate.ts` y `run-seed.ts` quedan fuera de D9 y se conservan, con su razón (§5, §8 unidad 6).
- D40 (14:17): los mensajes posteriores al corte se guardan con su fecha y se excluyen de comparaciones e informes (§2.2, §3.5, §3.8).
- D41 (14:17): verificación de C2 por muestra. Anulada por D44; no se cita como vigente.
- D42 (14:17): DP4 vuelve a D1; camino único de medios, sin confirmación previa ni variante (§0.1).
- D43: registro operativo; sin efecto en el diseño.
- D44 (2026-12-20 00:02): se elimina el tope de scroll; se mantienen el ritmo humano, la lectura sin envíos masivos y el máximo de 2 + 2 mensajes del ciclo E2E (§7.6, §9 C6).
- D45 (2026-12-20 00:05): C2 se verifica con la lista completa (pasos de 453 px, pausas de 1,5 a 3 s, parada cuando la lista deja de crecer en dos desplazamientos seguidos, sin tope). Se mide en F4, no en F2. C3 y C9 siguen con muestra de 5 chats, porque abrir un chat marca sus mensajes como leídos (§7.6, §9, §10).
- D46 (2026-12-20 00:18): DP10 confirmado; `reregistrar-gateway.ts` y `ensure-dev-org.ts` entran en D9 y se eliminan en la unidad 6 (§0.1, §5, §8).
- D47 (00:18): fuente del token de control en `data/control-token`, 0600, ignorado por git, 32 caracteres o más; implementación y prueba en la unidad 3 (§7, §8, §10).
- D48 (00:18): `merge-lid-conversations.mjs` entra en D9 y se elimina en la unidad 6 tras la prueba de identidad (§3.2, §5, §8).
- D49 (00:30): criterio de D9 y «nuestro» = commits de la cuenta del usuario (§5).
- D50 (00:30): ancla propia fuera; `sin_ancla_valida` para chats sin mensaje recibido con marca válida; cifra en §10.1, orden 12 (§0.1 DP6, §2.1, §3.4, §7.6, §10).
- D51 (00:30): `demasiado_grande` pasa por `pidiendo_reenvio` y termina en `error_descarga_persistente` con detalle `demasiado_grande`. El registro escribe «pendiente_reenvio»: es `pidiendo_reenvio` en este documento (§0.1 DP4, §2.3, §8 unidad 1).
- D52 (00:30): parada de C2: dos desplazamientos seguidos sin filas nuevas y final alcanzado. Corrige la condición de parada de D45 (§7.6).

### 10.1 Recálculo del prefijo (solo lectura)

Las órdenes leen el prefijo fijo (16.635.011 bytes, 2.575 líneas, sha256 `cb917cc8…`) de la captura viva sin modificarla, y escriben solo en `~/.cache/mcg-work/tmp`. Cada orden lleva `TMPDIR=$HOME/.cache/mcg-work/tmp`. Los programas `fig-1b.jq`, `fig-2c.jq` y `fig-3b.jq` están en `~/.cache/mcg-work/tmp/fig/`, fuera del repo. Lo que sigue a `# Esperado` es la salida del recálculo del 2026-12-20.

```sh
export TMPDIR=$HOME/.cache/mcg-work/tmp
CAP=$HOME/.local/share/multi_chat_gateway/captures-vinculacion-20261219/2026-12-19-primera-conexion
REC=$TMPDIR/recalculo-prefijo
FIG=$TMPDIR/fig
mkdir -p "$REC"

# 1. Líneas, bytes y sha256 del prefijo. Esperado: 2575 16635011 y cb917cc8897d36f2173901898e0307045ad0a9e4e3c2a6f414251968445ec3c3
TMPDIR=$HOME/.cache/mcg-work/tmp head -c 16635011 "$CAP/eventos.jsonl" | wc -lc
TMPDIR=$HOME/.cache/mcg-work/tmp head -c 16635011 "$CAP/eventos.jsonl" | sha256sum

# 2. Eventos por tipo (suman 2575). Esperado: contacts.upsert 690, lid-mapping.update 689, messages.upsert 551, messaging-history.set 483, chats.update 87, connection.update 26, creds.update 22, messages.update 9, labels.edit 5, settings.update 3, contacts.update 3, messaging-history.status 2, messages.delete 2, labels.association 2, chats.lock 1
TMPDIR=$HOME/.cache/mcg-work/tmp head -n 2575 "$CAP/eventos.jsonl" | jq -r .event | sort | uniq -c | sort -rn

# 3. syncType de messaging-history.set. Esperado: 0:1, 1:1, 3:2, 4:1, 5:1, 6:477
TMPDIR=$HOME/.cache/mcg-work/tmp head -n 2575 "$CAP/eventos.jsonl" | jq -r 'select(.event=="messaging-history.set") | (.payload.syncType | tostring)' | sort | uniq -c
# Sesión ON_DEMAND. Esperado: true 477
TMPDIR=$HOME/.cache/mcg-work/tmp head -n 2575 "$CAP/eventos.jsonl" | jq -c 'select(.event=="messaging-history.set" and .payload.syncType==6) | (.payload.peerDataRequestSessionId != null)' | sort | uniq -c

# 4. Mensajes: registros normalizados (fig-1b.jq) y estadísticas (fig-2c.jq)
TMPDIR=$HOME/.cache/mcg-work/tmp head -n 2575 "$CAP/eventos.jsonl" | jq -c -f "$FIG/fig-1b.jq" > "$REC/recs-prefijo.jsonl"
TMPDIR=$HOME/.cache/mcg-work/tmp jq -r .src "$REC/recs-prefijo.jsonl" | sort | uniq -c
# Esperado: chat 1211, contacto 690, hist_emb 1186, hist_top 18202, upsert 551
TMPDIR=$HOME/.cache/mcg-work/tmp jq -s -f "$FIG/fig-2c.jq" "$REC/recs-prefijo.jsonl"
# Esperado en esa salida: hist_top_claves_unicas 16957; repeticiones_dentro_de_hist_top 1245; chats_con_mensajes_unicos 506; chats_con_entrante 222; chats_solo_propios 284; medios_propios_objetos 4117; medios_propios_con_url 4116; medios_propios_sin_clave 1; medios_citados_objetos 290; unicos_ts_antes_corte 16919; unicos_ts_desde_corte 589; unicos_sin_contenido_o_protocolo 1480

# 5. Bloques ON_DEMAND. Esperado: 477 registros; 9563 mensajes de nivel superior; 467 con mensajes de nivel superior; 10 sin; 467 mensajes embebidos
TMPDIR=$HOME/.cache/mcg-work/tmp head -n 2575 "$CAP/eventos.jsonl" | jq -c 'select(.event=="messaging-history.set" and .payload.syncType==6) | {top: ((.payload.messages // []) | length), emb: ([(.payload.chats // [])[] | (.messages // [])[]] | length)}' | jq -s '{registros: length, mensajes_nivel_superior: (map(.top) | add), registros_con_mensajes_nivel_superior: (map(select(.top > 0)) | length), registros_sin_mensajes_nivel_superior: (map(select(.top == 0)) | length), mensajes_embebidos: (map(.emb) | add)}'

# 6. Ocurrencias, claves y equivalencias. Esperado: 19939 ocurrencias; 17508 claves; 0 y 0
TMPDIR=$HOME/.cache/mcg-work/tmp jq -s '
  def set(a): (a | map({key: ., value: true}) | from_entries);
  (map(select(.src=="upsert") | (.jid + "|" + .id)) | unique) as $UP
  | (map(select(.src=="hist_top") | (.jid + "|" + .id)) | unique) as $HT
  | (map(select(.src=="hist_emb") | (.jid + "|" + .id)) | unique) as $HE
  | (set($HT)) as $HTS
  | {
      ocurrencias: (map(select(.src=="upsert" or .src=="hist_top" or .src=="hist_emb")) | length),
      claves_unicas: (($UP + $HT + $HE) | unique | length),
      upsert_con_equivalente_en_historia: ([$UP[] | select($HTS[.])] | length),
      hist_emb_sin_equivalente_de_nivel_superior: ([$HE[] | select($HTS[.] | not)] | length)
    }' "$REC/recs-prefijo.jsonl"

# 7. Chats: lista frente a mensajes. Esperado: 1211 entradas; 515 distintos (101 pn, 399 lid, 15 grupo); 504 con mensajes en la lista; 11 sin mensajes; 2 fuera de la lista
TMPDIR=$HOME/.cache/mcg-work/tmp jq -s '
  def lookup(f): (map(f) | unique | map({key: ., value: true}) | from_entries);
  def suf($j): if ($j|endswith("@lid")) then "lid" elif ($j|endswith("@s.whatsapp.net")) then "pn" elif ($j|endswith("@g.us")) then "grupo" elif ($j|endswith("@broadcast")) then "broadcast" else "otro" end;
  (lookup(select(.src=="chat").jid)) as $C
  | (lookup(select(.src=="upsert" or .src=="hist_top" or .src=="hist_emb").jid)) as $M
  | ($C | keys) as $ck | ($M | keys) as $mk
  | {
      entradas_chat: (map(select(.src=="chat")) | length),
      chats_distintos: ($ck | length),
      chats_distintos_por_sufijo: ($ck | group_by(suf(.)) | map({key: suf(.[0]), value: length}) | from_entries),
      chats_con_mensajes_en_lista: ([$ck[] | select($M[.])] | length),
      chats_sin_mensajes_en_lista: ([$ck[] | select($M[.] | not)] | length),
      jids_con_mensajes: ($mk | length),
      jids_con_mensajes_fuera_de_lista: ([$mk[] | select($C[.] | not)] | length)
    }' "$REC/recs-prefijo.jsonl"

# 8. Mapeos @lid en tres fuentes: lid-mapping.update, lidPnMappings del historial y contactos con lid y número. Esperado: 3462 registros; 1312 lids; 1303 números; 0 lids con dos números; 8 números con dos lids
TMPDIR=$HOME/.cache/mcg-work/tmp head -n 2575 "$CAP/eventos.jsonl" | jq -c 'if .event=="lid-mapping.update" then {lid: .payload.lid, pn: .payload.pn} elif .event=="messaging-history.set" then (.payload.lidPnMappings[]? | {lid: .lid, pn: .pn}) elif (.event=="contacts.upsert" or .event=="contacts.update") then (.payload[]? | select(.lid != null and .phoneNumber != null) | {lid: .lid, pn: .phoneNumber}) else empty end' > "$REC/mapeos3-prefijo.jsonl"
TMPDIR=$HOME/.cache/mcg-work/tmp jq -s '{registros: length, lids_distintos: (map(.lid) | unique | length), numeros_distintos: (map(.pn) | unique | length), lids_con_dos_numeros: (group_by(.lid) | map(map(.pn) | unique | length) | map(select(. > 1)) | length), numeros_con_dos_lids: (group_by(.pn) | map(map(.lid) | unique | length) | map(select(. > 1)) | length)}' "$REC/mapeos3-prefijo.jsonl"

# 9. Nombres (fig-3b.jq) y cobertura. Esperado: 1643 identificadores (grupo 15, lid 401, pn 1227); 1238 con nombre real; 405 sin nombre (lid 371, pn 34); 369 @lid con mapeo; 30 @lid con nombre; 367 @lid sin nombre con número; 4 @lid sin nombre ni número
TMPDIR=$HOME/.cache/mcg-work/tmp head -n 2575 "$CAP/eventos.jsonl" | jq -c -f "$FIG/fig-3b.jq" > "$REC/obs-prefijo.jsonl"
TMPDIR=$HOME/.cache/mcg-work/tmp jq -n --slurpfile obs "$REC/obs-prefijo.jsonl" --slurpfile map "$REC/mapeos3-prefijo.jsonl" '
  def set(a): (a | map({key: ., value: true}) | from_entries);
  def suf($j): if ($j|endswith("@lid")) then "lid" elif ($j|endswith("@s.whatsapp.net")) then "pn" elif ($j|endswith("@g.us")) then "grupo" else "otro" end;
  def porSufijo: group_by(suf(.)) | map({key: suf(.[0]), value: length}) | from_entries;
  ($obs | map(select(.src=="universo").jid) | unique) as $U
  | (set($obs | map(select(.src!="universo").jid) | unique)) as $NS
  | (set($map | map(.lid) | unique)) as $MS
  | ($U | map(select(endswith("@lid")))) as $UL
  | ($U | map(select(($NS[.]) | not))) as $SIN
  | {
      universo: ($U | length),
      universo_por_sufijo: ($U | porSufijo),
      con_nombre_real: ([$U[] | select($NS[.])] | length),
      sin_nombre: ($SIN | length),
      sin_nombre_por_sufijo: ($SIN | porSufijo),
      lid_con_mapeo: ([$UL[] | select($MS[.])] | length),
      lid_con_nombre: ([$UL[] | select($NS[.])] | length),
      lid_sin_nombre_con_mapeo: ([$UL[] | select(($NS[.] | not) and ($MS[.]))] | length),
      lid_sin_nombre_sin_mapeo: ([$UL[] | select(($NS[.] | not) and ($MS[.] | not))] | length)
    }'

# 10. Contactos, estados y ptvMessage en el prefijo. Esperado: 690; 0; 0
TMPDIR=$HOME/.cache/mcg-work/tmp jq -r 'select(.src=="contacto") | .jid' "$REC/recs-prefijo.jsonl" | sort -u | wc -l
TMPDIR=$HOME/.cache/mcg-work/tmp head -c 16635011 "$CAP/eventos.jsonl" | grep -c 'status@broadcast'
TMPDIR=$HOME/.cache/mcg-work/tmp head -c 16635011 "$CAP/eventos.jsonl" | grep -c ptvMessage
# Referencia viva, sin cifra del diseño (el fichero crece): medido a las 14:21 del 2026-12-19, 22 líneas
# TMPDIR=$HOME/.cache/mcg-work/tmp grep -c 'status@broadcast' "$CAP/eventos.jsonl"

# 11. Corte y base de código. Esperado: 2026-12-18 00:00 -0500; en la lista de git solo aparecen ficheros de docs/
TMPDIR=$HOME/.cache/mcg-work/tmp TZ=America/Bogota date -d @1797570000 '+%F %T %z'
TMPDIR=$HOME/.cache/mcg-work/tmp git -C "$HOME/Proyectos/multi_chat_gateway" diff --name-only 924da2a 06aaf14

# 12. Chats sin ancla válida (D50). Un identificador tiene ancla válida si tiene al menos un mensaje recibido (fromMe false) con marca válida (I-C3: [1e9, 4.102.444.800)). Esperado: universo 517; con entrante de marca válida 222; sin ancla válida 295 (284 solo propios y 11 sin mensajes); entrantes sin marca válida 0; comprobacion_suma true; con marca mayor que cero, igual que con el rango, 295
TMPDIR=$HOME/.cache/mcg-work/tmp jq -s '
  (map(select(.src=="chat").jid) | unique) as $C
  | (map(select(.src=="upsert" or .src=="hist_top" or .src=="hist_emb"))) as $M
  | ($M | map(.jid) | unique) as $MJ
  | ($M | map(select(.fromMe == false).jid) | unique) as $IN
  | ($M | map(select(.fromMe == false and .ts >= 1000000000 and .ts < 100000000000).jid) | unique) as $AV
  | ($M | map(select(.fromMe == false and .ts > 0).jid) | unique) as $AP
  | (($C + $MJ) | unique) as $U
  | ($U - $AV) as $SIN
  | {
      universo: ($U | length),
      con_entrante_marca_valida: ($AV | length),
      sin_ancla_valida: ($SIN | length),
      sin_ancla_valida_sin_mensajes: (($U - $MJ) | length),
      sin_ancla_valida_solo_propios: (($MJ - $IN) | length),
      entrantes_sin_marca_valida: (($IN - $AV) | length),
      comprobacion_suma: ((($U - $MJ) | length) + (($MJ - $IN) | length) + (($IN - $AV) | length) == ($SIN | length)),
      sin_ancla_valida_con_marca_mayor_que_cero: (($U - $AP) | length)
    }' "$REC/recs-prefijo.jsonl"
```

## Revisión del director

Estado tras la segunda ronda: los puntos H1 a H5, M1 a M10, B1 a B5, D38 a D45, D46 a D52 y R2-8 a R2-17 están aplicados en el texto. El cierre COMPLETO lo da el director (B5); hasta entonces no se comitea.

| ID | Cambio | Sección |
|---|---|---|
| H1 | Replay sin fuente de respuestas: R pedía historial, A y B leían solo `red.jsonl` y §7.7 contradecía D37. Resuelto con D38: emparejamiento con bloques ON_DEMAND, `pendiente_de_red` y prueba roja antes del código. | §1.2, §2.1, §7.3, §7.4, §7.7, §8 (unidad 3), §9 (C1) |
| H2 | C2 sin declarar (muestra de 10 filas y estimación de 92). Superado por D44 y D45: C2 se mide con la lista completa en F4, y §10 lo declara como pendiente de medir (R2-8). | §7.6, §9 (C2), §10 |
| H3 | §7.1 tomaba bytes y líneas del manifest vivo. Usa el prefijo fijo: 16.635.011 bytes, 2.575 líneas, sha256 `cb917cc8…` (comprobado). | §7.1, Convenciones, §10 |
| H4 | DP4 contradecía D1 (camino único). Fijado con D42. | §0.1 (DP4) |
| H5 | Pendiente humano obsoleto sobre diálogos del navegador. Resuelto por D36; el pendiente se quitó. | §7 (navegador), §10 |
| M1 | `fuera_de_corte` descartaba mensajes, pero DP1 los persiste. Con D40 se guardan con su fecha y se excluyen de comparaciones e informes. | §2.2, §3.5, §3.8 |
| M2 | Estado `fin_de_historial` renombrado a `completo_segun_whatsapp` (D3 de la misión). | §2.1 |
| M3 | Faltaban la transición "sin mediaKey", los reenvíos en lotes y el tope de `en_espera_infra` (I-F1). Añadidos; el tope de 60 min se propone para F3. | §2.3, §8 (unidad 1) |
| M4 | Cifras de §10 sin fuente. Cada una lleva [M], [P], [D8], [N], [R], [C] o [V]; las [P] tienen comando en §10.1. | §10, §10.1 |
| M5 | C7 sin métrica en la base final. Métrica: pares @lid/número duplicados = 0, medida en F4. | §3.2, §9 (C7), §10 |
| M6 | "1.312 @lid con mapeo" contradecía §1.2. Alineado: 1.312 distintos en los eventos; 369 en el universo de 401 @lid. | §1.2, §10 |
| M7 | "Diferencias: 0" presentado como resultado. Ahora es valor esperado. | §4.4 |
| M8 | A y B usaban el mismo puerto que R. Las pasadas R, A y B van en serie, cada una con su instancia web en 8181. | §7 (preámbulo), §7.3, §7.4 |
| M9 | base-nueva y §5 contradecían D21 sobre secretos. base-nueva aplica migraciones y reproduce `asegurarOrganizacionDesarrollo` y `reregistrarGatewayDesarrollo`; ensure-dev-org no escribe secretos. | §5, §7.2 |
| M10 | Muestra de 5 chats para C3 y C9 sin declarar. Declarada; D45 mantiene la muestra. | §3.5, §7.6, §9, §10 |
| B1 | `identity.ts` sin ruta completa. Ahora packages/core/src/identity.ts:66-74. | §2.4, §8 (unidad 2), §10 |
| B2 | Índice único parcial (schema.ts:683-685) no declarado en I-M1. | §2.2 |
| B3 | Estados terminales implícitos y numeración AC/CA sin equivalencia. Terminales explícitos; AC1–AC6 equivalen a CA1–CA6. | Convenciones, §2.1–§2.4 |
| B4 | D6 no tratado; `GATEWAY_HISTORY_CURSOR_UNIT` fuera de la unidad 3. D6 aplicado en §7.6; la variable entra en la unidad 3. | §7.6, §8 (unidad 3) |
| B5 | Sin commit hasta COMPLETO. `merge-lid-conversations.mjs` quedaba como decisión del director (resuelto por D48 en la segunda ronda). | Encabezado (Estado), §10 |
| D38 | Replay con bloques ON_DEMAND, emparejamiento por chat y ancla, y `pendiente_de_red`. | §1.2, §2.1, §3.4, §7.3, §7.4, §7.7, §8, §9 |
| D39 | `migrate.ts` y `run-seed.ts` fuera de D9 y añadidos a §5 con su razón. | §5, §7.2, §8 (unidad 6) |
| D40 | Mensajes posteriores al corte: se guardan y se excluyen de comparaciones e informes. | §2.2, §3.5, §3.8 |
| D41 | Verificación de C2 por muestra. Anulada por D44; retirada de §7.6, §9 y §10. | §7.6, §9, §10 |
| D42 | DP4 vuelve a D1: camino único, sin confirmación previa ni variante. | §0.1 (DP4) |
| D43 | Registro operativo, sin efecto en el diseño. | Sin cambio |
| D44 | Se elimina el tope de scroll. Se mantienen ritmo humano, lectura sin envíos masivos y 2 + 2 mensajes E2E. | §7.6, §9 (C6) |
| D45 | C2 con lista completa en F4 (pasos de 453 px, pausas de 1,5 a 3 s, parada sin crecimiento). C3 y C9 con muestra de 5 chats, porque abrir un chat marca leídos. La condición de parada de D45 se corrige en D52. | §7.6, §7.7, §9, §10 |
| V1 | Chats: 11 de la lista sin mensajes y 2 @lid con mensajes fuera de la lista (antes 9). | §1.2, §3.4, §9 (C2), §10 |
| V2 | `ensure-dev-org.ts` no escribe secretos ni canales (`dev-org.ts`); corregido en §5. | §5, §10 |
| V3 | status@broadcast: 0 en el prefijo y 22 en el fichero vivo a las 14:21 (D37 citaba 2). | §1.2, §10 |
| V4 | D11 limita los hilos a dos y no prohíbe pruebas. Los comandos llevan TMPDIR. | Preámbulo de §7, §10 |
| V5 | Inventario: 14 scripts añadidos a §5 (migrate, run-seed, gateway-control, dev-local, check-strings-unused, rotate-master-key, lanzadores y load/). | §5 |
| D46 | DP10 confirmado: `reregistrar-gateway.ts` y `ensure-dev-org.ts` entran en D9; su lógica pasa a `base-nueva` y se eliminan en la unidad 6 de F3 (A1). | §0.1 (DP10), §5, §8 (unidad 6), §10 |
| D47 | Fuente del token de control: `data/control-token` (0600, ignorado por git, 32 caracteres o más). `gateway-control.sh` lo exporta si la variable no está definida; la pasada R lee el mismo fichero. Implementación y prueba en la unidad 3. Deja de bloquear (A2). | §7, §7.7, §8 (unidad 3), §10 |
| D48 | `merge-lid-conversations.mjs` entra en D9; la fusión pasa a la etapa de identidad, con prueba nueva en la unidad 2, y el script se elimina en la unidad 6 (A3). | §3.2, §5, §8 (unidades 2 y 6), §10 |
| D49 | Criterio de D9 escrito en §5; «nuestro» = commits de la cuenta del usuario (22 referencias de §5, comprobadas). `cuentas.sh` (6 líneas de escritura) entra en D9 como excepción pendiente del director (A4). | §5, §10 |
| D50 | Ancla propia fuera. `sin_ancla_valida` (antes `sin_ancla`) para chats sin mensaje recibido con marca válida. Medido: 295 de 517 (§10.1, orden 12) (A5). | §0.1 (DP6), §2.1, §3.4, §7.6, §9 (C2), §10 |
| D51 | `demasiado_grande` pasa por `pidiendo_reenvio` y termina en `error_descarga_persistente` con ese detalle. Filas de I-F2 corregidas (antes l.167, 171, 177 y 181). Detalle renombrado de `tamano_excede_limite` a `demasiado_grande` (A6). | §0.1 (DP4), §2.3, §8 (unidad 1), §10 |
| D52 | Parada de C2: dos desplazamientos seguidos sin filas nuevas y final alcanzado. Corrige la condición de D45 (A7). | §7.6 |
| R2-8 | C2 declarado en §10 como pendiente de medir en F4 (lista completa, D45), no como No verificado (B8). | §10 |
| R2-9 | §10 nombra C1–C10 con su fuente de medida, en tabla (B9). | §10 |
| R2-10 | C7: métrica de la base final, pares @lid/número duplicados = 0 (B10). | §9 (C7) |
| R2-11 | DP12: la regla de lectura se atribuye a D45; navegador-lista §6 no se cita porque no está verificado (B11). | §0.1 (DP12) |
| R2-12 | `cuentas.sh`: 6 líneas de escritura, no 11 (B12). | §5 |
| R2-13 | Corte D5 con fecha absoluta: 00:00 del día anterior a la ejecución, America/Bogota (B13). | Encabezado (Corte) |
| R2-14 | Lista completa de detalles de medio: las siete de DP4 (B14). | §2.3 |
| R2-15 | Definidos k_a (clave del mensaje ancla) y n (blockSize) (B15). | §2.1 |
| R2-16 | Contradicción resuelta: los arranques y paradas previstos de la pasada se registran y no cuentan como reinicios (B16). | §6, §7 |
| R2-17 | "Puntos no aplicados" actualizado (B17). | §10 (final) |

Puntos no aplicados: ninguno. Están aplicados H1 a H5, M1 a M10, B1 a B5, D38 a D45, D46 a D52 y R2-8 a R2-17. Decisiones del director que cierran el texto: D53 (diseño aceptado por comprobación directa de cada punto, sin tercera revisión independiente), D54 (los cuatro scripts de la misión que no escriben la base se eliminan en la unidad 6) y D55 (excepciones confirmadas: cuentas.sh y rotate-master-key.ts). D43 no cambia el diseño.
