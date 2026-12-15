# Experimento: identidad @lid frente a número en ON_DEMAND (2026-12-15)

Estado: PARCIAL. El cambio de código está hecho y probado con tests, pero no se ha verificado en vivo: el gateway quedó parado tras el reinicio y no volvió a conectar solo. Continuación: `2026-12-14-identidad-lid-pn.md` (experimento anterior, no ejecutado).

Contacto de prueba: número autorizado (enmascarado 3126***4409). Identificador @lid enmascarado: 3961***0929.

## Hallazgo clave

La petición ON_DEMAND no depende del `chatJid` del chat, sino del `remoteJid` de la clave del cursor (`oldest_key`) que se pasa a `fetchMessageHistory`. En el código anterior, un chat @lid pedía por número si su cursor venía de un mensaje cuyo `remoteJid` era el número. Por eso el log "por @lid" no garantizaba que la petición fuera por @lid.

## Copia de seguridad

- `apps/gateway-baileys/.backup-identidad-20261215/src` (copia de `src` antes de editar).

## Cambio de código

- `src/history/identity.ts` (nuevo): `resolveRequestJid` (solo cambia @lid con número conocido), `maskJid` (3126***4409).
- `src/socket.ts`: `resolvePn(lid)` con `signalRepository.lidMapping.getPNForLID`. Solo lectura local, sin red.
- `src/history/service.ts`: `backfillStep` pide por el JID resuelto y registra `history.identity_resolved` con el par enmascarado. `history.on_demand_request` ahora se registra tras la petición e incluye `peerDataRequestSessionId`.
- Tests: `test/identity.test.ts` (nuevo) y un test en `test/service.test.ts` (un @lid con y sin mapeo). Resultado: 9 ficheros, 106 tests en verde; `tsc --noEmit` sin errores.

## Experimento en vivo (gateway anterior al cambio, mismo cursor en ambos brazos)

Cursor común: mensaje `AC0D90E0…` a 1767105151 (el más antiguo que conoce el gateway para el número).

| Brazo | Clave de la petición | Respuesta | Mensajes | Peticiones extra |
|---|---|---|---|---|
| A | @lid (280293961420929@lid) | ~2,9 s | 0 | 0 |
| B | número (573000000001@s.whatsapp.net) | ~2,3 s | 0 | 0 |

Lectura: con este cursor no hay nada anterior que devolver en ninguno de los dos caminos. No confirma ni descarta la hipótesis. Hace falta un cursor a mitad de historial, y con ese cursor aún no se ha medido.

## Reinicio

- Antes: app pid 24563; gateway pid 301908 (hijo 301955); último heartbeat 1797301445253 con `connected:true`.
- Parada con `scripts/launcher/multichatgateway.sh --stop`: correcta (SIGTERM al gateway).
- Arranque de la app con el launcher: correcto (app pid 382280).
- El gateway NO se ha levantado: `gateway.listening` no aparece. Arrancarlo requiere pulsar "Conectar WhatsApp" en Canales con sesión de propietario, que no está disponible en este entorno. Pendiente.

## Pendiente

1. Arrancar el gateway desde Canales y confirmar `gateway.listening` y `gateway.heartbeat_state` con `connected:true`.
2. Con el código nuevo: una petición ON_DEMAND para el @lid con un cursor a mitad de historial. Debe aparecer `history.identity_resolved` y la petición debe ir por número. Contar mensajes emparejando por `peerDataRequestSessionId`.
3. Si el número devuelve más mensajes que el @lid con el mismo cursor, el cambio queda confirmado. Si no, revisar la hipótesis.

## Estado de la base del historial

Tras los dos brazos se restauraron los estados, cursores y elementos de cola originales (verificado contra la copia en `/tmp/identidad/originales.json`). Ningún backfill quedó activo.

## Ejecución en vivo (2026-12-15, pid 652098)

Resultado: NO CONCLUYENTE. No se envió ninguna petición ON_DEMAND. Ninguna conclusión sobre número frente a @lid.

### Paso 1: código cargado

- Arranque del pid 652098: 2026-12-15 02:47:02 UTC.
- `src/history/identity.ts` y `src/history/service.ts`: modificados 2026-12-15 02:19 UTC, antes del arranque. El código nuevo está cargado.
- `history.identity_resolved` en el log de este pid: 0. Esperado: solo se emite con una petición ON_DEMAND a un @lid con número conocido, y todavía no ha habido ninguna.

### Paso 2: cursor elegido

- Contacto: 3126***4409. Chat por número `573000000001@s.whatsapp.net`: estado pending, 254 mensajes importados. Su @lid (`lid-mapping`): 3961***0929.
- Cursor de borde ya probado (2025-12-30 14:32:31 UTC, 0 mensajes en el intento anterior): descartado.
- Cursor elegido: mensaje entrante a mitad de historial (posición 128 de 259 en cola), 2026-07-25 13:42:06 UTC, epoch 1784986926.

### Paso 3: por qué no se envió nada

- Las peticiones ON_DEMAND las dispara el bucle de backfill de forma automática, con el `oldest_key` de cada chat (`backfillStep`, `service.ts`).
- No hay ruta para pedir un JID y un cursor concretos. `/api/history/control` solo admite pause, resume y retry_failed.
- Forzar el cursor o la identidad exige escribir `oldest_key` en `history.sqlite` (prohibido: solo SELECT) o cambiar código y reiniciar el gateway (requiere sesión de propietario en Canales).

### Log del pid 652098 (desde el arranque)

- Peticiones ON_DEMAND: 0. Respuestas: 0. Mensajes: 0.
- Errores 401, 403, 429, `device_removed`, `conflict` y timeouts: 0.
- Errores de medios: 15 `red al subir medio: TypeError: fetch failed` y 6 `socket_no_conectado` (reintentos de la lane medios). No son de la prueba, pero conviene vigilarlos.
- Heartbeat: `connected:true` en 02:49 UTC.

### Pendiente para responder la pregunta

Un camino seguro: un cambio pequeño que permita lanzar una petición ON_DEMAND controlada (JID y cursor elegidos) desde el propio gateway, con la misma ventana de 60 s y el tope de 3 peticiones. Requiere revisión y reinicio con sesión de propietario.

## Sonda controlada (sesión posterior, 2026-12-15)

Estado: CÓDIGO LISTO Y PROBADO. Sin reinicio, sin sondas en vivo. Pregunta de identidad (@lid frente a número) SIN RESPONDER.

### Código

- `src/history/probe.ts` (nuevo): `parseProbeRequest` (valida JID, cursor en segundos, límite 1–50), `probeCursorKey`, y `takeProbeCommand` (lee `<dataDir>/history-probe.json`, lo reclama con un renombrado y lo encola).
- `src/history/service.ts`: `requestProbe` encola la sonda en la misma cola (tipo `backfill_chat`, sin `chatJid` en la carga útil, para que las consultas por chat no la tomen). `probeStep` hace UNA petición ON_DEMAND, registra `history.probe_request` y `history.probe_response` (mensajes, rango de fechas, tiempo de respuesta) y no reintenta. `captureSync` no encola las respuestas de sondas: se emparejan por `peerDataRequestSessionId` y no tocan cursores ni chats.
- `src/index.ts`: consulta el fichero de comandos cada 2 s (sin puertos nuevos ni rutas públicas).
- Copia previa: `apps/gateway-baileys/.backup-probe-20261215/src`.
- Tests: `test/probe.test.ts` (10 tests nuevos). Resultado: 10 ficheros, 116 tests en verde (antes 9 y 106). `tsc --noEmit` sin errores.

Limitación conocida: si la respuesta llega antes de que la sonda registre su sessionId (ventana de milisegundos, igual que en el backfill), se encola como historial normal y puede mover el cursor. Las respuestas tardías tras el timeout sí se absorben.

### Por qué no se ha reiniciado

- El gateway (pid 652098) sigue conectado. Último heartbeat `connected:true`: 1797303246013 (2026-12-15T02:54:06Z).
- `multichatgateway.sh --stop` deja la marca `gateway-parada-manual.json`. Mientras exista, /canales no arranca el gateway. Solo la borra el botón "Conectar WhatsApp" con sesión de propietario, que no está disponible en este entorno.
- Parar ahora dejaría WhatsApp desconectado sin forma de volver a conectarlo desde aquí. Por eso no se ha parado.

### Cursor elegido (solo lectura de history.sqlite)

- Chat `3126***4409@s.whatsapp.net`: 259 mensajes en la cola, 136 entrantes.
- Cursor: mensaje entrante `ACA70A157DAF76A763932524D230BF5C`, 2026-06-01T21:15:26Z (epoch 1780348526), posición 68 de 136 entrantes.
- Chat `280293961420929@lid`: 1 mensaje, estado `complete`.

### Pendiente (cuando haya sesión de propietario)

1. Parar con el lanzador (`multichatgateway.sh --stop`), arrancarlo y pulsar "Conectar WhatsApp" en Canales. Confirmar `gateway.listening`, `connected to WA` y heartbeat `connected:true` en menos de 3 minutos.
2. Escribir `<dataDir>/history-probe.json` (escribir a un temporal y renombrar) con `cursorTs` en segundos, `cursorFromMe:false`, `cursorKey` = id del cursor, `limit` 50, y `jid` = `280293961420929@lid`. Es la sonda 1.
3. Esperar 60 s. Sonda 2: mismo cursor, `jid` = número `<JID_NUMERO>@s.whatsapp.net`.
4. Comparar `history.probe_response.messages` de ambas. Máximo 3 sondas. Parar ante 401, 403, 429, `device_removed` o `conflict`.

## Resultados de la sonda (2026-12-15, pid 911360)

Estado: EJECUTADA. Dos sondas, sin 401, 403, 429, `device_removed` ni `conflict`. Gateway conectado (heartbeat `connected:true` 03:07:41 UTC; código de sonda cargado, arranque 03:07:08 UTC).

Cursor: `ACA70A157DAF76A763932524D230BF5C`, 2026-06-01 21:15:26 UTC (epoch 1780348526), mensaje 69 de 136 entrantes. Verificado con SELECT sobre `history_queue`. Límite 50, `cursorFromMe:false`.

| Sonda | JID | Mensajes | Rango de fechas (UTC) | Respuesta |
|---|---|---|---|---|
| A | `280293961420929@lid` (3961***0929) | 50 | 2026-04-15 17:06:51 a 2026-06-01 21:15:25 | 2,36 s |
| B | `573000000001@s.whatsapp.net` (3126***4409) | 0 | sin mensajes | 1,61 s |

Conclusión: con este cursor, el número NO devuelve más mensajes que el @lid; devuelve 0 frente a 50. La hipótesis de que el número devuelve más no se confirma. Con una medición por brazo, es evidencia, no prueba. Consecuencia a revisar: el cambio que resuelve @lid a número en `backfillStep` podría dejar sin historial los chats cuyo cursor pide por número. Antes de mantenerlo, repetir con otro cursor.

### Subidas de medios tras el reinicio

- `history.upload_failed` con `red al subir medio: TypeError: fetch failed`: 18 desde el arranque del pid 911360 (03:07:08 UTC). Todas caen en los últimos 10 min, porque el proceso lleva menos de 10 min. Ritmo aproximado: 6 por minuto. Los fallos siguen tras el reinicio.
