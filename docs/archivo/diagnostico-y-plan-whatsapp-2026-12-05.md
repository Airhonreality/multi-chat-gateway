# Diagnóstico y plan: WhatsApp (conexión, historial, estados y QA)

Fecha de la sesión: 2026-12-05 (horas en UTC salvo que se indique). Rama: `ux/sincronizacion-lanzador-qa`.

Alcance: solo lectura. No se han editado ficheros de código, no se han hecho commits y no se ha tocado la app ni el gateway en marcha. Las bases se usaron como copias en `/tmp/diag`.

Leyenda de verificación:
- **VERIFICADO**: confirmado en código leído, en log o en copia de base.
- **PARCIAL**: el síntoma está verificado, la causa es probable.
- **SUPUESTO**: hipótesis sin confirmar. Se indica qué falta para confirmarla.

Leyenda de severidad:
- **BLOQUEA**: impide usar WhatsApp o sincronizar el historial.
- **CONFUNDE**: texto, estado o botón que dice algo falso o no tiene salida.
- **COSMÉTICO**: mejora de texto o de detalle.

---

## Estado actual observado (snapshot)

- Gateway: no hay proceso en marcha. El último (pid 1289969) arrancó 2026-12-06T01:26:09Z y terminó con SIGTERM a las 01:28:25Z.
- Base de la app (copia): gateway `status=offline`, último latido `01:28:09Z`. Canal `channels.status=degraded`. Último sync `ok=false, reason=gateway_offline` (01:19:22Z). `history_import_progress.state=paused`.
- Historial (copia de `history.sqlite`): `pause={"paused":true,"auto":true,"reason":"Pausa automática: 3 desconexiones en 10 min"}`. Cola: 20.148 mensajes `pending` con `attempts=0`, 797 chats `backfill_chat` `pending`, 3 `dead` por timeout. `messages_imported=4539`. Sin avance desde ~01:10Z.
- Tests hoy: `apps/web` `vitest run` 195/195 OK; `apps/gateway-baileys` `vitest run` 82/82 OK. Los tests citados como intermitentes pasaron 6/6 aislados cada uno.

---

## A) DIAGNÓSTICO

### A1. Historial: pausa automática y cola bloqueada

**D01. El historial queda pausado y no avanza (20.148 mensajes y 797 chats pendientes).** BLOQUEA.
- Síntoma: "Pausado" desde 01:10Z; no hay progreso después.
- Causa: la pausa automática se activó en el proceso pid 1076213 con tres desconexiones: 408 "QR refs attempts ended" (01:06:37Z), 408 (01:09:19Z) y cierre sin código (01:10:53Z). El `laneLoop` duerme mientras `pause.paused` (`apps/gateway-baileys/src/history/service.ts` ~193). Los mensajes no se procesan.
- Estado: **VERIFICADO** (log, copia de `history.sqlite`).

**D02. Un QR caducado (408) cuenta como desconexión para la pausa automática.** BLOQUEA.
- Causa: `gateway.ts:50-52` solo excluye el 515. Un 408 "QR refs attempts ended" llega como `healthType=disconnected` y llama a `noteDisconnect()`. Eso dispara `RateGuard` (`history/rate-guard.ts`) con `disconnectLimit=3` (`config.ts:116`).
- Estado: **VERIFICADO** (código y timestamps del log).

**D03. El contador de desconexiones vive en memoria y se reinicia con cada proceso.** CONFUNDE.
- Causa: `RateGuard.disconnects` no se persiste. Un reinicio borra el conteo, pero el historial pausado sí se persiste en `history_meta`.
- Estado: **VERIFICADO** (código).

**D04. Los cierres provocados por SIGTERM cuentan como desconexiones.** CONFUNDE.
- Causa: al recibir SIGTERM, `index.ts` llama a `client.stop()`, que cierra el socket. Baileys emite "connection closed" con `reason=undefined`. Ese cierre se trata como desconexión (`gateway.ts:52`). El cierre lo causa el parado, no WhatsApp.
- Estado: **VERIFICADO** en secuencia de log (9 eventos SIGTERM; cada uno precedido de "connection closed" con `reason undefined`). Se confirma que es el parado el que provoca el cierre, no al revés. **SUPUESTO**: que el SIGTERM sea siempre un parado legítimo (ver D08).

**D05. El arreglo "noteConnected reanuda la pausa automática" y el "515 no cuenta" están en código pero NO verificados en vivo.** BLOQUEA (hasta comprobarlo).
- Causa: `history/service.ts:254-258` y `gateway.ts:36, 52` tienen el arreglo. El proceso pid 1289969 (arranque 01:26:09Z) corrió con el código anterior: `gateway.ts` y `service.ts` se modificaron a las 01:28:16Z (mtime local 20:28 = UTC-5). Por eso en el log no aparece `history.auto_resumed` tras la conexión de 01:27:38Z. No hay test para `noteConnected` ni para el 515 (`apps/gateway-baileys/test/service.test.ts:364` solo prueba `noteDisconnect`).
- Estado: **arreglado en código, sin verificar en vivo, sin test**.

**D06. "Reanudar" no aparece en "Más opciones" cuando el historial está pausado automáticamente.** BLOQUEA (la salida existe, no se ve).
- Causa principal: el panel de historial solo se renderiza cuando el paso del asistente es `done`: `apps/web/src/app/canales/page.tsx:109` (`historyPanel={baileys && gatewayRow && step === "done" ? ... : null}`). Las auto-pausas suceden cuando el gateway está caído, y entonces `step` no es `done`. El panel no se monta, así que no hay menú ni "Reanudar".
- Causa secundaria: `historyControlAvailability` (`apps/web/src/lib/history/progress.ts:42-52`) solo da `resume` si `state==="paused"`. Con el gateway caído, el `state` se lee de la base y puede no ser `paused` según cuándo se escribió por última vez.
- Estado: **VERIFICADO** (código). La parte "no aparece" con el gateway caído es **PARCIAL** (lógica confirmada, no reproducida en UI).

**D07. "Pausar/Reanudar" acepta la orden aunque el gateway esté caído, sin feedback.** CONFUNDE.
- Causa: `POST /api/history/control` (`apps/web/src/app/api/history/control/route.ts`) encola `pendingControl` en la base (`packages/db/src/history-import-state.ts`) sin comprobar que el gateway esté vivo. La orden se aplica solo cuando el gateway vuelve a llamar a `progress` (`service.ts` ~700-705). El panel muestra el progreso devuelto sin decir "pendiente".
- Estado: **VERIFICADO** (código).

**D08. Origen de los SIGTERM al gateway: no identificado.** BLOQUEA (causa de reconexiones y de QR nuevo).
- Hechos: 9 eventos "El proceso terminó (señal SIGTERM)" en el log. El código que envía SIGTERM es `apps/web/src/app/canales/gateway-proceso.ts:96-100` (`detenerGrupo`), llamado solo desde `detenerProcesoAnterior` (`gateway-proceso.ts:139`), que llama `actions.ts:101` dentro de `connectGatewayAction`. Y el launcher (`scripts/launcher/multichatgateway.sh:137-160`) solo envía SIGTERM con `--stop`. En 01:28:25Z no hubo ninguna petición a `/canales` antes del SIGTERM (la primera posterior es a las 01:28:37Z).
- Estado: **NO IDENTIFICADO**. **SUPUESTO**: que venga de fuera del código (terminal, `--stop`, o un proceso externo). Para confirmarlo hay que instrumentar: registrar en `detenerGrupo` y en el handler de SIGTERM del gateway el PID emisor y el origen (ver T4.5).

**D09. "Conectar" mata un gateway en curso (QR a medio escanear) cuando el botón se reactiva a los 90 s o tras recargar.** BLOQUEA.
- Causa 1: `ConnectButton` (`whatsapp-wizard.tsx`, ~líneas 79-112) vuelve a habilitar el botón a los `LIMITE_ARRANQUE_MS` (90 s, `canales/state.ts:20`) mientras el gateway sigue arrancando. Un clic llama a `connectGatewayAction`, que con `enLinea=false` y gateway vivo devuelve `arrancar` con `detenerPid` (`gateway-arranque.ts`, `decidirArranque`, rama "atascado"). Se envía SIGTERM al gateway que estaba escaneando.
- Causa 2: tras recargar la app, `gatewayArrancado()` (`gateway-proceso.ts:39`) solo mira el registro en memoria (`globalThis`). Si el gateway sigue vivo por el PID file, la página muestra "Conectar". Pulsarlo llama a `decidirArranque` con `pidArchivo` vivo y `enLinea=false`: arranca otro y mata el anterior.
- Efecto: sesión nueva y QR nuevo, aunque la sesión anterior estuviera casi conectada.
- Estado: **VERIFICADO** (código). Que haya ocurrido en los 90 s concretos del usuario: **SUPUESTO** (no hay log de clics).

**D10. El 401 "device_removed"/"conflict" borra la sesión de inmediato.** BLOQUEA (causa de "pide QR de nuevo").
- Causa: `socket.ts:186-197`: ante 401 o 500 se llama `resetSession()` (`socket.ts:221-236`), que hace `rm` del directorio de sesión y `vault.clear()`. No se distingue entre desvinculación real (`device_removed`) y conflicto con otro socket.
- Evidencia: log 22:12:07Z `stream:error code 401 conflict type device_removed`, justo después de "resyncing critical_block" (pid 1499439). Además la base tiene 55 eventos `gateway.session_closed`.
- Estado: **VERIFICADO** (código + log + base). Que el conflicto venga de otro socket del mismo número: **SUPUESTO** (hay indicios: `connection_replaced` existe en el código, y en el log hubo un proceso previo "pid 1894831" con 401 seguidos).

**D11. Ráfagas de 401 "Connection Failure" tras reiniciar (pid 1499439, 22:12Z y varias líneas en 2026-12-05T22:12:07-26Z; y otra ráfaga en 23:14-23:15Z con pid 1894831).** CONFUNDE.
- Causa probable: credenciales restauradas desincronizadas (ver D12). **SUPUESTO**.

### A2. Sesión y Bad MAC

**D12. Bad MAC repetido: 243 ocurrencias desde ~00:43Z.** BLOQUEA (mensajes entrantes pueden perderse o no descifrarse).
- Síntomas verificados: "Failed to decrypt message with any known session" + "Session error: Bad MAC" (243). También 24 `tried remove, but no previous op` y 41 líneas `restored state ... from snapshot` con resincronización repetida desde `v0`.
- Causa raíz probable (**SUPUESTO**, pero con código que lo sostiene):
  1. `vault.ts` `snapshot()` lee todos los ficheros del directorio mientras Baileys escribe (sin lock ni escritura atómica). Puede capturar un fichero a medio escribir, o perder uno que se borra entre `readdir` y `stat` (esto haría fallar el snapshot; el log no muestra `session_snapshot_failed`, así que no ha pasado, pero la captura inconsistente sí es posible).
  2. `snapshot()` se llama desde `creds.update` (`socket.ts:170`), desde `heartbeat` cada 30 s (`gateway.ts:104-107`) y desde `stop()` (`socket.ts:272`). Llamadas concurrentes sin mutex sobre el mismo fichero (`fs.writeFile` directo, no atómico).
  3. `restore()` (`vault.ts`, `start()` en `socket.ts:116`) sobrescribe los ficheros del directorio con la última foto. Si el proceso murió (SIGKILL) entre snapshots, las claves Signal nuevas se pierden y la foto restaurada queda por detrás de lo que WhatsApp conoce: Bad MAC.
  4. En los reinicios por SIGTERM sí hay snapshot final (`stop()`), pero en SIGKILL no.
- Estado: síntomas **VERIFICADO**; causa raíz **SUPUESTO**. Para confirmarla: contar Bad MAC por proceso y comparar con la presencia de `restore` (ver T0.5).

**D13. El vault de sesión puede quedar ilegible si el snapshot se interrumpe.** BLOQUEA (en el peor caso, QR).
- Causa: escritura directa del fichero cifrado (`vault.ts` `snapshot`). Un corte a mitad deja el fichero truncado. `restore()` lanza y `start()` falla.
- Estado: **VERIFICADO** (código). Ocurrencia: **no observada** en el log.

**D14. Un `qrPending: true` persiste cuando el gateway está conectado.** CONFUNDE.
- Causa: `gateway.ts:30` guarda `this.qr` y no lo limpia al abrir la conexión (`socket.ts:180` tampoco). El heartbeat envía `qrPending: this.qr.length > 0` (`gateway.ts:104`).
- Evidencia: heartbeat `connected:true, qrPending:true` a 01:27:39Z y 01:28:09Z.
- Estado: **VERIFICADO**.

**D15. Pairing: un fichero cifrado puede leerse como "legado en claro" (1 de cada 256 veces).** BLOQUEA de forma intermitente.
- Causa: `pairing.ts:127` decide "versión anterior en claro" por `raw[0] === 0x7b` ("{"). El fichero cifrado empieza por el IV aleatorio de 12 bytes (`crypto.ts`). Si el primer byte es 0x7b, se intenta parsear como JSON, falla, y `readStoredConfig` lanza `StoredConfigUnreadableError`. En `ensurePaired` (`pairing.ts:202-225`) eso fuerza un re-emparejamiento con código nuevo y una clave de cifrado nueva, y la sesión Baileys cifrada con la clave anterior queda ilegible: **QR otra vez**.
- Estado: **VERIFICADO** (código y probabilidad). Ocurrencia real: **SUPUESTO** (no hay log que lo muestre).

### A3. Conexión: estados, arranque y WhatsApp

**D16. El gateway no arranca solo al abrir la app.** BLOQUEA.
- Causa: solo `connectGatewayAction` lanza el proceso. No hay arranque en el launcher ni al cargar `/canales`. La página solo muestra el botón. Además, `ensurePaired` ya soporta arrancar sin código si hay configuración guardada (`pairing.ts:208-220`, devuelve `"stored"`), así que el arranque automático es viable.
- Estado: **VERIFICADO** (código).

**D17. Estados contradictorios: "Degradado", "Sin conexión", "Conectado" y "Listo" a la vez.** CONFUNDE (alta).
- Causa: hay tres fuentes sin sincronizar.
  - `channels.status` (tabla `channels`), que cambia con los eventos de salud (`packages/db/src/gateway-repo.ts:33-39, 168-199`). Un `disconnected` la deja en `degraded`.
  - `gateways.status` (tabla `gateways`), que el heartbeat actualiza (`gateway-repo.ts:151-161`: `online` si `connected`, si no `degraded`).
  - La página `/sources` muestra `channel.status` ("Degradado", `apps/web/src/app/sources/page.tsx:116-122`). La página `/canales` muestra `gateway.status` ("Conectado") y el paso del asistente "Listo" (`wizardStepOf`). La cabecera de la bandeja usa `gatewayIsOnline` (`inbox-view.ts:54-61`).
  - Un heartbeat conectado no actualiza `channels.status`. Si el evento "connected" no llegó o se perdió, el canal queda "degradado" mientras el gateway está "online".
- Estado: **VERIFICADO** (código; en la base, `channels.status=degraded` con `gateway.status=offline`, coherente con el estado actual, pero la divergencia exacta del usuario es **PARCIAL**).

**D18. "Sincronización pendiente" y "No se pudo sincronizar… Hace 8 min" con el canal conectado.** CONFUNDE.
- Causa: `syncChannel` (`apps/web/src/app/canales/sync.ts`) solo escribe un registro cuando se ejecuta. `autoSyncIfStaleAction` (`apps/web/src/app/sources/actions.ts:49-65`) solo lo reejecuta si el registro tiene más de 15 min (`sync-policy.ts`, `AUTO_SYNC_STALE_MS`). Mientras tanto se muestra el último fallo. Además, la comprobación en sí es un falso sync: solo mira el heartbeat y no sincroniza nada.
- Estado: **VERIFICADO** (código; registro en base con `ok=false`).

**D19. Textos de sincronización obsoletos: "El canal no responde. Comprueba que el comando de arranque sigue en marcha en tu ordenador".** CONFUNDE.
- Causa: `apps/web/src/lib/strings.ts:482-483` (`gateway_never_connected`, `gateway_offline`) habla de un comando manual que ya no existe (la app arranca el gateway). Además "Reintentar" y "Sincronizar todo" repiten una comprobación de heartbeat, no una sincronización.
- Estado: **VERIFICADO**.

**D20. El asistente no explica el estado con el gateway caído.** CONFUNDE.
- Causa: `wizardStepOf` (`apps/web/src/app/canales/wizard-step.ts`) devuelve `connect` o `scan` sin texto de causa. Con `hasHeartbeat=true` y `online=false` muestra "Escanear QR" aunque no haya QR vigente. Con el gateway caído, la pantalla no dice "pulsa Conectar para volver a arrancar".
- Estado: **VERIFICADO** (código).

**D21. "Escanear QR" no avanza a "Listo" durante minutos.** CONFUNDE (parcial).
- Causa probable: `wizardStepOf` solo llega a `done` con `gateway.status=online`. Ese estado llega con el evento "connected" o con el heartbeat `connected:true`. Tras un 515, el reinicio y la reconexión tardan (en el log: 515 a 01:27:29Z, abierto a ~01:27:38Z, heartbeat conectado a 01:27:39Z). Con la versión de código del momento, el heartbeat de 30 s y el cierre por SIGTERM pueden dejar el estado en `offline`.
- Estado: **PARCIAL**. Los minutos del usuario no se han reproducido en los logs disponibles.

**D22. El aviso del botón a los 90 s y la pantalla "no confirmada".** CONFUNDE.
- Hechos: el texto ya cambió (`strings.ts:322`: "WhatsApp no ha confirmado la conexión en 90 segundos…"). Pero el botón se reactiva a los 90 s (ver D09), y el umbral no mira si ya hay QR escaneado, solo el tiempo.
- Estado: **VERIFICADO** (texto y código). El texto es correcto como primer paso, pero no debería ofrecer reiniciar sin avisar.

**D23. "Volver a arrancar WhatsApp" y "Conectar WhatsApp" son dos botones con la misma acción.** CONFUNDE.
- Causa: `ConnectButton` usa la misma acción (`connectGatewayAction`) con dos etiquetas. Un clic en "Volver a arrancar" mata una sesión en curso (ver D09).
- Estado: **VERIFICADO** (código).

### A4. Identidades (LID) y conversaciones

**D24. 343 de 426 conversaciones son `@lid` y sin nombre; 68 son teléfonos; la misma persona aparece varias veces.** CONFUNDE (alta).
- Causa: no hay mapeo LID→teléfono en el código (búsqueda de `lid`/`lidMapping`: sin resultados en `apps/*/src` y `packages/*/src` fuera de tests). El mapeo se puede obtener de Baileys (`signalRepository.lidMapping`) o de `remoteJidAlt`/`participantAlt` de los mensajes.
- Hechos verificados en la copia de la base: 426 conversaciones; 343 `@lid`, 68 `@s.whatsapp.net`, 14 `@g.us`; 426 sin `chat_display_name`. En el historial: 587 chats `@lid` de 796 (`history_chats`).
- Estado: **VERIFICADO**.

**D25. Todas las conversaciones están en `history_state=pending` aunque el historial tenga 15 chats `complete`.** CONFUNDE.
- Causa: `conversations.history_state` no se actualiza desde el progreso del historial (no se encontró el escritor en el camino de progreso).
- Estado: **VERIFICADO** en base. Causa exacta: **SUPUESTO** (falta buscar el escritor; no encontrado en esta pasada).

### A5. Pantallas de bandeja y cabecera

**D26. La cabecera de la bandeja dice "Sin conexión" también cuando falla la lectura de la bandeja (red o error).** CONFUNDE.
- Causa: `apps/web/src/components/inbox/header-status.ts:40-48`: `status==="error"` o `"disconnected"` devuelve `headerOffline`, aunque el canal esté conectado. Mezcla error de red con canal caído.
- Estado: **VERIFICADO** (código).

**D27. Errores de la app: `uncaughtException: Error: aborted (ECONNRESET)`.** CONFUNDE (estabilidad).
- Hechos: 20 ocurrencias en `app.log`. Son conexiones HTTP cortadas por el cliente (navegador o recarga) que llegan a un `uncaughtException` del servidor de desarrollo.
- Estado: **VERIFICADO** (log). Causa exacta: **SUPUESTO** (probablemente recargas o cierres del navegador durante una petición).

**D28. "Timed Out" en el gateway (9 ocurrencias) y 3 chats `dead` por "timeout esperando la respuesta de historial bajo demanda".** CONFUNDE.
- Estado: **VERIFICADO** en log y base. Causa: **SUPUESTO** (respuestas lentas de WhatsApp al pedir historial).

### A6. Tests y QA

**D29. "El QA falla todo": hoy no se reproduce.** CONFUNDE (en el QA).
- Hechos: `apps/web` `vitest run` 195/195 (29 ficheros). `apps/gateway-baileys` `vitest run` 82/82 (7 ficheros). `launcher-script.test.ts` (13/13) y `pairing.test.ts` (10/10) pasaron 6 de 6 veces cada uno, aislados.
- Playwright (e2e) NO se ha ejecutado: arrancaría un `next dev` en el mismo repo y podría colisionar con la app en marcha. Pendiente hacerlo con un directorio y un puerto propios.
- Estado: **VERIFICADO** (resultados de hoy). Intermitencia: **NO reproducida**.

**D30. Causas de intermitencia que el código permite (aunque no se reprodujeron).**
- a) `pairing.test.ts` / `pairing.ts:127`: el 1/256 de D15. **VERIFICADO** (código).
- b) `launcher-script.test.ts`: el puerto se elige al cargar el módulo (`puertoDisponible`, línea ~32) y se usa después (`servirEnPuerto`, ~139-150); entre ambos momentos otro proceso puede tomarlo (carrera). Además la prueba deja procesos `sleep 120` detachados (~159). Timeout 60 s por llamada (~93). **VERIFICADO** (código). Causa de fallo real: **SUPUESTO**.
- Estado: **PARCIAL**.

**D31. Cobertura de los arreglos: los arreglos recientes no tienen test.** CONFUNDE.
- Faltan tests para: `noteConnected` (reanudación automática), exclusión del 515, clasificación de 408 (D02), `saveProgress` con orden pendiente (D07 y D33), `recordHeartbeat` desde la ruta (el arreglo ya está verificado en base, D32), `wizardStepOf` con la tabla completa de combinaciones, `headerConnection`, textos de `sync.reason`.
- Estado: **VERIFICADO** (búsqueda de tests).

**D32. Gateway: el heartbeat fija `lastHeartbeatAt` (arreglo verificado).** Estado: **VERIFICADO** (copia de base: `gateways.last_heartbeat_at = 2026-12-06T01:28:09Z`). No es defecto; se incluye para cerrar la lista de arreglos.

**D33. Reanudar (orden pendiente) se aplica: arreglo verificado.** `saveProgress` (`packages/db/src/history-import-state.ts`) ya lee antes de borrar. Verificado en log: `history.control action=resume` a 00:43:43Z tras la orden de la app (`POST /api/history/control` a 00:43:40Z). Nota: el arreglo funciona cuando el gateway está vivo (ver D07).

---

## Resumen de conteos

- Defectos listados: 31 (D01-D31). Arreglos verificados: 2 (D32 heartbeat, D33 reanudar orden).
- Mayoría VERIFICADA (código, log o copia de base). Las excepciones se marcan explícitamente como PARCIAL o SUPUESTO en cada entrada.
- PARCIALES: D06 (lógica confirmada, no vista en UI), D21 (minutos del usuario no reproducidos), D30b (carrera del puerto confirmada en código, fallo real no reproducido), D25 (estado confirmado, escritor no localizado).
- SUPUESTOS / NO IDENTIFICADOS: D08 (origen de SIGTERM, la pieza que más falta), D12 (causa raíz de Bad MAC), D11 (401 por conflicto), D27 y D28 (causas).
- Arreglados en código pero NO verificados en vivo: D05 (noteConnected y exclusión del 515). El gateway que corrió después del cambio no existe todavía, y no hay tests.

---

## B) PLAN

Orden: primero lo que bloquea el uso (conexión estable e historial que avanza), luego coherencia de estados y textos, después botones en el momento correcto, luego identidades y QA. La parte de tests de la fase 0 se hace en paralelo porque es barata y evita falsos fallos.

Restricción: las tareas que tocan el gateway en marcha necesitan permiso del usuario para reiniciarlo.

### Fase 0: que WhatsApp conecte y el historial avance

**T0.1. No contar como desconexión lo que no lo es (D02, D03, D04).**
- Archivos: `apps/gateway-baileys/src/gateway.ts` (handler `onDisconnected`, líneas ~39-52); `apps/gateway-baileys/src/history/rate-guard.ts`.
- Cambio: contar solo `healthType==="disconnected"` con `statusCode` real de WhatsApp (no 408, no 515, no `undefined`). Un cierre por parado propio (`shutdown`) no debe contar: marcar el parado con una bandera antes de `client.stop()`.
- Aceptación: tests en `service.test.ts`: tres 408 no pausan; tres cierres con `undefined` durante shutdown no pausan; tres desconexiones reales en 10 min sí pausan.
- Riesgo: bajo. Si una pausa real no se detecta, hay un límite de WhatsApp sin frenar. Mitigar: mantener 429/403 intactos.
- Orden: 1.

**T0.2. Verificar y cubrir la reanudación automática (D05).**
- Archivos: `apps/gateway-baileys/src/history/service.ts` (`noteConnected`, 254-258); `apps/gateway-baileys/src/gateway.ts` (36, 52); tests en `test/service.test.ts`.
- Cambio: añadir test `noteConnected reanuda solo la pausa automática`. Tras el cambio, reiniciar el gateway (con permiso) y comprobar en log `history.auto_resumed`.
- Aceptación: test verde; log `history.auto_resumed` tras reconexión; en la copia de base `pause.paused=false`.
- Riesgo: medio (requiere reiniciar el gateway del usuario).
- Orden: 2.

**T0.3. Arranque automático del gateway al abrir la app (D16).**
- Archivos: `scripts/launcher/multichatgateway.sh` (tras "App lista"); `apps/web/src/app/canales/gateway-proceso.ts`; o un endpoint de arranque invocado desde `/canales` solo en el cliente (no en GET de servidor).
- Cambio: si hay canal Baileys con configuración guardada y no hay PID vivo, arrancar el gateway sin código (`ensurePaired` devuelve `stored`). Si no hay configuración, dejar el botón.
- Aceptación: con la app recién abierta, `gateway.heartbeat_state` aparece en menos de 60 s sin pulsar nada; test de `construirArranqueGateway` sin código.
- Riesgo: medio. Un arranque automático con código caducado debe mostrar el botón, no fallar en silencio.
- Orden: 3.

**T0.4. No matar un gateway que está escaneando (D09, D23).**
- Archivos: `apps/web/src/app/canales/actions.ts` (`connectGatewayAction`, ~83-101); `apps/web/src/app/canales/gateway-arranque.ts` (`decidirArranque`); `apps/web/src/app/canales/whatsapp-wizard.tsx` (`ConnectButton`); `apps/web/src/app/canales/state.ts:20`.
- Cambio: `decidirArranque` no mata un proceso vivo que está en "esperando QR" o "conectando" sin pedir confirmación. Reemplazar la rama "atascado" por la opción explícita "Reiniciar WhatsApp" con texto "Se pedirá un QR nuevo". Un solo botón con estado (Conectar / Esperando escaneo / Reiniciar).
- Aceptación: tests de `decidirArranque` con `pidArchivo` vivo y `enLinea=false` (debe reutilizar, no matar); el botón no se reactiva en "esperando escaneo" sin la opción de reinicio.
- Riesgo: bajo-medio.
- Orden: 4.

**T0.5. Investigar y estabilizar la sesión (D10, D12, D13).**
- Archivos: `apps/gateway-baileys/src/socket.ts` (`connection.update` 186-197; `resetSession` 221-236); `apps/gateway-baileys/src/vault.ts`.
- Cambio:
  1. Antes de tocar nada, hacer copia de `apps/gateway-baileys/data/` y registrar cuántos Bad MAC hay por proceso.
  2. `resetSession` solo ante `device_removed` confirmado (y con el socket ya cerrado). Ante `conflict` o `connection_replaced`, no borrar: reintentar con backoff y avisar.
  3. `vault.snapshot`: escritura atómica (fichero temporal + `rename`), serializado con una cola (un solo snapshot a la vez), y snapshot tras cada escritura de claves (no solo cada 30 s).
  4. `vault.restore`: no sobrescribir un directorio que ya tiene datos más recientes (comparar versiones o restaurar solo a directorio vacío).
- Aceptación: test de `vault` con snapshots concurrentes (100 llamadas) que deja un fichero legible; test de `resetSession` que no borra con `conflict`; en vivo, 0 Bad MAC en 2 h de sesión conectada (medido con el contador del log).
- Riesgo: alto. Un error puede obligar a reemparejar. Mitigar con copia previa y cambios por etapas.
- Orden: 5 (con copia de seguridad previa).

**T0.6. Pairing: detección de fichero legado sin ambigüedad (D15, D30a).**
- Archivos: `apps/gateway-baileys/src/pairing.ts` (`readStoredConfig`, línea ~127).
- Cambio: marcar el formato cifrado con una cabecera (magic + versión) y tratar como legado solo si además el JSON parsea. Para ficheros antiguos, mantener la detección actual con el parseo como criterio final.
- Aceptación: test que fuerza un IV con primer byte 0x7b y comprueba que se lee como cifrado (1000 iteraciones).
- Riesgo: bajo.
- Orden: 6 (barato; puede ir antes si se quiere).

**T0.7. Historial: destrabar la cola y el backfill (D01, D28).**
- Archivos: `apps/gateway-baileys/src/history/service.ts` (lanes, `processOne`); `apps/gateway-baileys/src/history/store.ts`.
- Cambio: tras una reanudación, verificar que la cola `message` baja (20.148 pendientes). Revisar el backoff del backfill con `socket_no_conectado` para no quemar intentos. Medir el ritmo.
- Aceptación: en la copia de base, `history_queue` `message pending` baja de forma sostenida durante 10 min con gateway conectado; `backfill dead` sin crecer.
- Riesgo: medio (WhatsApp puede limitar el ritmo; hay 429/403 que ya pausan).
- Orden: 7.

**T0.8. Instrumentar el origen de SIGTERM (D08).**
- Archivos: `apps/web/src/app/canales/gateway-proceso.ts` (`detenerGrupo`, `lanzarGateway`); `apps/gateway-baileys/src/index.ts` (handler SIGTERM).
- Cambio: registrar en el log de la app quién llamó a `detenerGrupo` (motivo: arranque, parado, sesión atascada). En el gateway, registrar `process.ppid` y la razón de cierre al recibir SIGTERM.
- Aceptación: cada SIGTERM del log tiene un motivo asociado; si aparece uno sin motivo, es externo.
- Riesgo: bajo. Hacerlo antes de T0.4 para medir.
- Orden: 0 (en paralelo, para tener datos).

### Fase 1: coherencia de estados y textos

**T1.1. Una sola fuente de verdad para el estado del canal (D17).**
- Archivos: `packages/db/src/gateway-repo.ts` (`recordHeartbeat`, `recordHealth`, `CHANNEL_STATUS_BY_HEALTH`); `apps/web/src/app/sources/page.tsx` (116-122); `apps/web/src/lib/inbox-view.ts`; `apps/web/src/components/inbox/header-status.ts`.
- Cambio: función pura `estadoDelCanal(gateway, ultimoEvento, ahora)` que devuelve un único estado (conectado, conectando, esperando QR, caído, nunca conectado). Usarla en `/sources`, `/canales`, bandeja. Dejar de leer `channel.status` para la UI de Baileys (o sincronizarlo en el heartbeat).
- Aceptación: tabla de tests de `estadoDelCanal` con todas las combinaciones; la misma etiqueta en las tres páginas (comprobación read-only con Playwright).
- Riesgo: medio (toca varias pantallas).
- Orden: 8.

**T1.2. Sincronización honesta (D18, D19).**
- Archivos: `apps/web/src/app/canales/sync.ts`; `apps/web/src/app/canales/sync-policy.ts`; `apps/web/src/app/sources/actions.ts` (49-65); `apps/web/src/lib/strings.ts` (474-499).
- Cambio: para Baileys, "Sincronizar" = comprobar el estado (sin inventar un "sync"). Quitar "Reintentar"/"Sincronizar todo" si no añaden nada, o hacer que re-evalúen el estado en el momento. Actualizar los textos de `reason` (sin "comando de arranque"). "Sincronización pendiente" solo si el último intento falló y el estado actual no es conectado.
- Aceptación: tests de `syncChannel` con cada estado; textos revisados sin referencias a comandos manuales (`grep` en `strings.ts`).
- Riesgo: bajo.
- Orden: 9.

**T1.3. Asistente con texto según estado (D20, D21, D22 de texto).**
- Archivos: `apps/web/src/app/canales/wizard-step.ts`; `apps/web/src/app/canales/page.tsx` (71, 103); `apps/web/src/lib/strings.ts` (316-330).
- Cambio: `wizardStepOf` más un `mensajePaso` por estado (esperando QR vigente, conectando tras escanear, caído con "pulsa Conectar para volver a arrancar", conectado). Eliminar "Escanear QR" sin QR vigente.
- Aceptación: tabla de tests de todas las combinaciones de `hasChannel`, `hasHeartbeat`, `online`, `hasQr`, y del estado de QR; cada combinación tiene texto y una sola acción.
- Riesgo: bajo.
- Orden: 10.

**T1.4. qrPending solo con QR vigente (D14).**
- Archivos: `apps/gateway-baileys/src/gateway.ts` (30, 104); `apps/gateway-baileys/src/socket.ts` (180, 226).
- Cambio: limpiar `qr` al abrir la conexión (`connection === "open"`).
- Aceptación: test: tras `onConnected`, el heartbeat envía `qrPending:false`.
- Riesgo: bajo.
- Orden: 10 (junto con T1.3).

**T1.5. Cabecera de la bandeja: distinguir error de red de canal caído (D26).**
- Archivos: `apps/web/src/components/inbox/header-status.ts` (40-48); `apps/web/src/lib/strings.ts` (80).
- Cambio: `error` muestra "No se pudo actualizar", no "Sin conexión". "Sin conexión" solo con `channel==="offline"`.
- Aceptación: tabla de tests de `headerConnection` (9 combinaciones).
- Riesgo: bajo.
- Orden: 11.

### Fase 2: botones y acciones en el momento correcto

**T2.1. El panel de historial visible con el canal, no solo en "Listo" (D06).**
- Archivos: `apps/web/src/app/canales/page.tsx` (109); `apps/web/src/components/history/history-import-panel.tsx` (122, 147-150).
- Cambio: mostrar el panel siempre que haya canal Baileys. Con estado `paused` mostrar "Reanudar" como acción principal (no solo en el menú) y el motivo de la pausa.
- Aceptación: en Playwright de solo lectura con progreso simulado en `paused`, el botón "Reanudar" es visible con el gateway caído (test con mock de `/api/history/status`).
- Riesgo: bajo.
- Orden: 12.

**T2.2. Orden de control con feedback real (D07).**
- Archivos: `apps/web/src/app/api/history/control/route.ts`; `apps/web/src/lib/history/wiring.ts` (125-135); `history-import-panel.tsx` (`runAction`).
- Cambio: si el gateway no ha reportado en los últimos 5 min, responder 202 con `pendiente: true` y el panel dice "Se aplicará cuando WhatsApp vuelva a conectarse".
- Aceptación: test de la ruta con gateway sin latido: respuesta con `pendiente:true`; el panel muestra el texto.
- Riesgo: bajo.
- Orden: 12.

**T2.3. Historial en la bandeja solo cuando haya datos (verificación).**
- Cambio: no mostrar "Importando" si la importación no ha empezado. Revisar `progress()` en `service.ts` (664-677) para que `pending` sea distinto de `paused`.
- Aceptación: tests de `progress()` por estado.
- Riesgo: bajo.
- Orden: 13.

### Fase 3: identidades y datos

**T3.1. Mapeo LID→teléfono (D24).**
- Archivos: `apps/gateway-baileys/src/history/mapper.ts`; `apps/gateway-baileys/src/socket.ts` (`signalRepository.lidMapping`); `packages/db` (identidades de contacto); `apps/web/src/app/inbox` (agrupación).
- Cambio: usar `remoteJidAlt`/`participantAlt` y el mapeo de Baileys para guardar `chat_jid` normalizado y el teléfono. Fusionar conversaciones duplicadas en una migración con copia previa y modo simulación.
- Aceptación: test del mapper con fixture `remoteJidAlt`; en copia de base, las 343 `@lid` quedan con teléfono cuando el mapeo existe, y el recuento de duplicados baja.
- Riesgo: alto (migración de datos). Hacerla con copia y en simulación primero.
- Orden: 14.

**T3.2. Nombre visible de respaldo (D24).**
- Cambio: si no hay nombre, mostrar `pushName` o el número, no "sin nombre".
- Aceptación: test de la lista con conversación sin nombre y con `pushName`.
- Riesgo: bajo.
- Orden: 14.

**T3.3. `history_state` de conversaciones (D25).**
- Cambio: localizar el escritor (no encontrado en esta pasada) y escribir el estado cuando el progreso cambie.
- Aceptación: tras completar un chat, su conversación pasa a `complete` en la copia de base.
- Riesgo: bajo. Falta buscar el escritor.
- Orden: 14.

### Fase 4: QA y tests

**T4.1. Tests de los arreglos ya hechos (D05, D31).**
- Archivos: `apps/gateway-baileys/test/service.test.ts`; `apps/web/src/app/canales/wizard-step` (test nuevo); `apps/web/src/components/inbox/header-status` (test nuevo).
- Cambio: tests de `noteConnected`, 515, 408, `saveProgress` con orden pendiente, `wizardStepOf` completo, `headerConnection` completo, `sync.reason`.
- Aceptación: tests nuevos verdes; cada fase de la lista tiene su test antes de cerrarla.
- Riesgo: bajo.
- Orden: 0 (en paralelo a la fase 0).

**T4.2. Launcher test: eliminar la carrera del puerto (D30b).**
- Archivos: `apps/web/src/lib/launcher-script.test.ts` (~32, ~139-160).
- Cambio: pedir el puerto justo antes de cada prueba que lo necesita; cerrar y matar los `sleep` en `afterAll`; reducir el timeout con un valor explícito.
- Aceptación: 20 ejecuciones seguidas verdes; no quedan procesos `sleep 120` tras la suite (`pgrep -f "sleep 120"` vacío).
- Riesgo: bajo.
- Orden: 0.

**T4.3. Ejecutar e2e con puerto y directorio propios (D29).**
- Cambio: `E2E_PORT_OFFSET=100` y un directorio de datos separado; no reutilizar `.next` de la app en marcha. Documentar el comando.
- Aceptación: `pnpm exec playwright test` verde (o lista de fallos clasificada) sin tocar la app del usuario.
- Riesgo: medio (puede consumir tiempo y recursos).
- Orden: 15.

**T4.4. Medición de Bad MAC y de latencia de mensajes (D12, punto 10 del encargo).**
- Cambio: contador de Bad MAC por proceso en el log; medir latencia desde `messages.upsert` hasta `POST /api/webhooks/baileys-gateway` (ya hay timestamps en el log).
- Aceptación: informe con mediana y p95 de latencia de 100 mensajes reales.
- Riesgo: bajo.
- Orden: 15.

**T4.5. Instrumentación de SIGTERM (D08).**
- Ver T0.8. Aceptación en T0.8.

---

## Notas de método y límites

- No se han abierto las pantallas con Playwright: los defectos de UI son verificados por código y por textos, no por captura. Las pantallas de Sincronización, bandeja y cabecera deben comprobarse en el paso de T1.1 y T2.1.
- Las horas del log están en UTC (`Z`). Las de `ls` son locales (UTC-5); se convirtieron al comparar.
- No se han tocado el gateway ni la app del usuario. Para aplicar T0.2, T0.3, T0.5 y T0.7 hace falta reiniciar el gateway; pedir permiso antes.
- El origen de los SIGTERM (D08) no está resuelto. Es el punto que más impacta en la estabilidad y no se puede cerrar solo con lectura de código; T0.8 lo resuelve con datos.
