# Evaluación de arquitectura: importación de historial de WhatsApp (2026-12-06)

Alcance: solo lectura. No se ha editado código, no se ha hecho ningún commit, no se ha reiniciado ni detenido ningún proceso y no se ha borrado ningún dato. Las consultas a la base se hicieron sobre copias en `/tmp/eval-arq/` (ver sección "Notas de método").

Convención: **VERIFICADO** = comprobado con código (archivo y función), log o consulta de solo lectura. **SUPUESTO** = inferencia razonable que no se ha podido comprobar.

---

## 0. Resumen de hechos clave

| Magnitud | Valor | Fuente |
|---|---|---|
| Chats en la cola del gateway | 815 (800 `pending`, 15 `complete`) | `history.sqlite` (copia), `history_chats` |
| Chats `@lid` | 587 de 815 (72 %) | `history_chats` |
| Elementos `backfill_chat` pendientes / en curso | 799 / 1 | `history_queue` |
| Elementos `message` `done` | 26.481 | `history_queue` |
| Elementos `message` `pending` (todos con `attempts = 0`, último error 503) | 94 | `history_queue` |
| Elementos `dead` | 0 (tras el "revive" al reconectar) | `history_queue` |
| Mensajes en el núcleo (PGlite de la app) | 26.585 (24.436 de historial, 2.149 en tiempo real) | copia de `.pglite-data` |
| Medios (imagen, vídeo, audio, documento) capturados | **0** (en cola y en núcleo) | ambas bases |
| Mensajes de tipo `system` en el núcleo | 4.139, de ellos 2.142 "Aviso de sistema (ciphertext)" | copia de `.pglite-data` |
| Pares consecutivos mal ordenados por `seq` | 22.328 de 25.768, en 488 conversaciones | copia de `.pglite-data` |
| Contactos con `phone_e164` informado | 0 de 814 | copia de `.pglite-data` |
| Conversaciones con `history_state` distinto de `pending` | 0 de 814 | copia de `.pglite-data` |
| Peticiones ON_DEMAND con respuesta registrada en el log | **0** (171 timeouts de 60 s) | `app.log`, `service.ts` |
| Reintentos por 503 del núcleo | ~18.800 sobre 1.509 elementos distintos | `app.log` |

---

## A) Diagnóstico de arquitectura

Gravedad: **C** = crítica (bloquea el objetivo o daña datos visibles), **A** = alta, **M** = media, **B** = baja.

### Bloque 1. Cola y reintentos

**D01. (C) Los fallos de infraestructura no tienen techo: reintento infinito sin dead-letter.**
- Evidencia: `HistoryService.handleFailure` (service.ts) trata `InfraError` y `CoreHttpError` 5xx como infra y llama a `store.release()`, que **devuelve el intento** (`attempts = MAX(attempts-1,0)`) y reprograma con `backoffFor(1)` (~2 s fijos). No hay contador de infra ni límite. VERIFICADO en código.
- Log: 18.785 líneas `history.infra_retry`, 1.509 `id` distintos. El elemento `127699` (un `message` de un chat `@s.whatsapp.net`) aparece 324 veces. Sigue `pending`, `attempts = 0`, error "core POST /api/gateway/events -> 503". VERIFICADO.
- Impacto: colas que no progresan, carga constante sobre el núcleo, y el lane de mensajes duerme en backoff (367 `history.lane_backoff`). Mientras tanto, la cola de mensajes queda bloqueada y el backfill no avanza de forma fiable.
- Por qué es de diseño: la regla "el fallo del entorno no gasta intento" es correcta para cortes de red, pero no distingue un fallo transitorio de uno determinista (un evento que siempre falla). No hay clasificación ni cuarentena.

**D02. (A) Un evento envenenado condena el lote completo de 100.**
- Evidencia: `apps/web/src/app/api/gateway/events/route.ts` procesa los eventos en un bucle; cualquier excepción de `ingestHistoryEvent` (sin captura por evento) llega a `withGatewayHistory` (`apps/web/src/lib/history/gateway-route.ts:54`), que responde 503 para **todo** el lote. En el gateway, `EventBatcher.run` (batcher.ts) rechaza todas las promesas del lote, así que los 100 elementos vuelven a la cola juntos. VERIFICADO en código.
- Evidencia de datos: los 94 `message` pendientes son consecutivos en la cola y tienen el mismo error. VERIFICADO.
- Causa exacta del fallo del evento `AC0E…` (que sigue sin estar en el núcleo): **SUPUESTO** (no determinable sin `HISTORY_ERROR_DETAIL=1`, ver D07).

**D03. (A) La prioridad y el orden de la cola mezclan unidades de tiempo.**
- Evidencia: `next_attempt_at` es epoch en ms (`1796…`) para casi todo, pero 793 elementos `backfill_chat` pendientes tienen valores `1000006`…`1000798` (ordinales, no tiempos). VERIFICADO en la copia de la base. Un elemento en curso (`id 4473`) tiene `1000005`.
- Consecuencia: `claim()` ordena por `next_attempt_at`, así que el orden de backfill es el valor ordinal artificial y cualquier reprogramación real (epoch ms) lo manda al final. Además, en 4.572 pares de backfill, el chat que se atiende antes tiene un cursor **más antiguo** que el siguiente (`oldest_ts`). VERIFICADO.
- Causa probable: la reordenación manual de los pendientes (copia de seguridad `backup-antes-orden-recencia-*`). **SUPUESTO** que el script la escribió así (el patrón de valores lo sugiere).
- Relación con el defecto original: `enqueueBackfillForPending` (service.ts) ordena por `oldestTs`, pero el cambio de orden de la cola sustituyó los tiempos por ordinales en lugar de usar una prioridad separada.

**D04. (M) Mensajes, medios, backfill y tiempo real comparten la misma tabla sin prioridad explícita.**
- Evidencia: `history_queue` tiene `kind` (`message`, `media`, `backfill_chat`) y los lanes filtran por `kind`. Los mensajes realtime que no son texto entrante (`captureRealtime`, p. ej. salientes del teléfono) entran en la misma cola de historial, con la misma ruta de reintento. VERIFICADO en código.
- Impacto: la entrega de un mensaje saliente en tiempo real depende del estado del backfill y de la infraestructura (D01). Un lote grande de historial puede retrasar mensajes en vivo.

**D05. (M) Backoff por elemento, no por chat ni por cuenta.**
- Evidencia: `backoffFor` usa `attempt` del elemento. Un chat que no responde agota 5 intentos (5 × 60 s + backoff) y pasa a `partial` (`handleFailure`). Peor caso con 800 chats: 800 × 5 × 60 s ≈ 66 horas solo de espera, con `chatConcurrency = 1`. VERIFICADO por cálculo sobre la configuración por defecto (`GATEWAY_HISTORY_CHAT_CONCURRENCY=1`, `MAX_ATTEMPTS=5`, `RESPONSE_TIMEOUT_MS=60000`).
- Impacto: un solo tipo de fallo (sin respuesta de WhatsApp) consume toda la cola de backfill.

**D06. (M) Los chats `partial` se revierten en cada reconexión.**
- Evidencia: `noteConnected` llama a `reviveFailedBackfill`, que devuelve a `pending` todos los backfills `dead` de chats `partial`, con `attempts = 0`. VERIFICADO en código.
- Impacto: un bucle de conexión/desconexión reinicia el conteo de reintentos y repite las peticiones sin respuesta.

### Bloque 2. Estrategia de carga frente a WhatsApp

**D07. (C) Las peticiones ON_DEMAND no obtienen respuesta y el diseño no tiene diagnóstico de esa ruta.**
- Evidencia de log: 171 `timeout esperando la respuesta de historial bajo demanda`; 54 notificaciones `got history notification` y **ninguna** con `syncType` ON_DEMAND (los tipos son FULL, RECENT, INITIAL_BOOTSTRAP, PUSH_NAME, etc.). VERIFICADO.
- Evidencia de código: `fetchOlder` llama a `sock.fetchMessageHistory(count, oldestKey, oldestTsMs)`. En Baileys 6.17.16 esto envía `peerDataOperationRequestType: HISTORY_SYNC_ON_DEMAND` con `chatJid = oldestMsgKey.remoteJid`, `oldestMsgFromMe`, `oldestMsgId` y `oldestMsgTimestampMs` (`node_modules/.../Socket/messages-recv.js:689-705`). VERIFICADO en la librería instalada.
- No se registra el ACK del servidor a la petición PDO ni el `peerDataRequestSessionId` devuelto. Sin eso no se puede distinguir "WhatsApp no recibió" de "recibió y no respondió". VERIFICADO en código (`fetchOlder` solo devuelve el id).
- Hipótesis pendientes (del plan `plan-experimentacion-historial-2026-12-06.md`, H1–H7): unidades del timestamp (ms frente a s), clave con `remoteJid` `@lid`, ritmo, y antigüedad del chat. **SUPUESTO** sobre cuál es la causa.
- Impacto: el mecanismo principal del backfill no ha funcionado nunca en esta cuenta, y el diseño sigue construyendo encima.

**D08. (A) Carga por chat en serie sin presupuesto global, con ritmo definido por bloque y no por cuenta.**
- Evidencia: `config.ts` (`pauseMinMs=1000`, `pauseMaxMs=3000` entre bloques), `chatConcurrency=1`, `blockSize=50`. Cada chat pide su historial completo hasta agotarlo. No hay presupuesto de peticiones por hora ni límite de chats por sesión. VERIFICADO en código.
- Riesgo: el plan original (`docs/08-plan-historial-completo.md:27`) reconoce que WhatsApp no aprueba estas operaciones y que hay riesgo de bloqueo. El ritmo de 1–3 s entre bloques no limita el número total de peticiones. **SUPUESTO** que el riesgo real es el volumen agregado y no el intervalo, pendiente de H6.

**D09. (M) La sincronización inicial depende de un heurístico frágil para marcar "completo".**
- Evidencia: `captureSync` marca completo con `isLatest` (solo lo fija Baileys en sincronizaciones no ON_DEMAND, y `isLatest` depende de `creds.processedHistoryMessages`) o tras 30 s sin lotes (`scheduleSyncIdle`). VERIFICADO en código (`process-message.js:141-155` de Baileys).
- Impacto: si los lotes llegan con más de 30 s de separación, la sincronización se da por completa antes de tiempo. Como el backfill se encola de nuevo al completar chats nuevos, el daño es acotado. **SUPUESTO** en cuanto a la frecuencia real.

**D10. (M) Baileys 6.17.16 se mantiene sin validación con cuenta real.**
- Evidencia: `docs/08-plan-historial-completo.md:277` marca "Sin cambios (deuda)" para Baileys 6 y dice que sin una cuenta real no se puede validar una migración.
- Búsqueda web (contexto, no diagnóstico): los issues que aparecen sobre `fetchMessageHistory` y ON_DEMAND se refieren a Baileys 7.0.0-rc (p. ej. el issue de Hermes Agent sobre `shouldSyncHistoryMessage`, y el issue 2083 sobre `loadMessages`), y los de LID describen que los mensajes de historial no siempre traen `remoteJidAlt`. Fuentes: [Hermes issue 11951](https://github.com/NousResearch/hermes-agent/issues/11951), [Baileys issue 2083](https://github.com/WhiskeySockets/Baileys/issues/2083), [Baileys discussion 2551](https://github.com/WhiskeySockets/Baileys/discussions/2551). **No son directamente aplicables a 6.17.16**, pero indican que la ruta ON_DEMAND ha sido frágil entre versiones.

### Bloque 3. Identidad (LID y número)

**D11. (C) No existe mapeo LID ↔ número, y la identidad de conversación es el JID textual.**
- Evidencia de código: el mapeador usa `key.remoteJid` como `chatJid` (`mapper.ts`) sin mirar `remoteJidAlt`. `ingestHistoryEvent` deriva la identidad con `channelIdentityId(organizationId, event.chatJid)` (packages/core/src/use-cases/history.ts). No hay ninguna referencia a `lidMapping` en `apps/*/src` ni `packages/*/src` fuera de tests. VERIFICADO.
- Evidencia de datos: 587 de 815 chats son `@lid` (72 %). En el núcleo, los 814 contactos tienen `phone_e164` nulo, **incluidos** los que tienen número en el JID: `createHistoryConversation` escribe `phoneE164: null` (VERIFICADO). La misma persona puede tener una conversación por LID y otra por número, según el canal por el que llegue el mensaje. Cuántos duplicados reales hay: **SUPUESTO** (no se ha contrastado con nombres).
- Impacto: el backfill se ejecuta por LID y no sabe si ese chat existe también por número. La UI no puede mostrar un teléfono. La cola duplica trabajo.
- Documentado y diferido: `docs/08-plan-historial-completo.md:153` y `:220` ("vinculación diferida") y el diagnóstico D24 del 5 de diciembre. El mismo defecto ya estaba identificado y no se ejecutó.

**D12. (M) El identificador de LID no se usa como clave de búsqueda ni de cursor.**
- Evidencia: `fetchOlder` usa el `remoteJid` del cursor; si el chat cambia de LID a número, el cursor guardado apunta a un JID que WhatsApp ya no usa para ese chat. **SUPUESTO** que esto ocurre; comprobable con H4 (tipo de chat frente a respuesta).

### Bloque 4. Límites de la cola bajo fallo

**D13. (A) Un chat agota reintentos por timeout y queda `partial` sin causa visible.**
- Evidencia: 10 entradas `history.dead` con `attempts: 5` y error de timeout en el log. Tras agotar, `setChatState(partial)`. El panel muestra "parcial" sin indicar que WhatsApp no respondió. VERIFICADO en código y log.
- Por qué se agota: cada intento espera 60 s (`responseTimeoutMs`), sin respuesta, y el backoff global no distingue "sin respuesta" de "error de red".

### Bloque 5. Acoplamiento gateway ↔ app

**D14. (A) La ingesta devuelve 503 genérico sin causa y el diagnóstico está desactivado.**
- Evidencia: `withGatewayHistory` captura cualquier excepción y responde 503 `HISTORY_UNAVAILABLE` (`gateway-route.ts:54`). El detalle solo se registra con `HISTORY_ERROR_DETAIL=1`. En el log hay 320 `history.gateway.failed` con `error: "Error"` y sin detalle. VERIFICADO.
- Línea de tiempo verificada: el primer 503 es **2026-12-06 02:23:29Z**, no 04:03. A las 04:03:05Z (`gateway.session_reset`, ver D17) el gateway borró su sesión. Los 503 duraron hasta ~12:35Z (~10 horas).
- Causa del primer fallo: **SUPUESTO** (la app usa PGlite, con una sola conexión; una transacción concurrente o un bloqueo podría explicar el error genérico, pero no hay evidencia).

**D15. (M) El progreso se empuja por HTTP sin reconciliación y la orden de control se entrega una sola vez.**
- Evidencia: `pushProgress` (gateway) envía el progreso cada 15 s y tras cada cambio. El núcleo guarda el último progreso como un blob (`saveProgress`, `packages/db/src/history-import-state.ts`) y devuelve la orden pendiente, **borrándola en la misma sentencia**. Si la respuesta HTTP se pierde, la orden de pausa o reanudación se pierde. VERIFICADO en código.
- Evidencia de log: 6 `history.progress_post_failed` y 5 respuestas 500 a `/api/gateway/history/progress`. VERIFICADO.
- Impacto: la UI puede mostrar un estado distinto del real. El gateway es la única fuente de verdad del progreso y el núcleo solo guarda una copia.

**D16. (M) El núcleo tiene dos caminos de estado que no coinciden.**
- Evidencia: `conversations.history_state` existe en el esquema, pero `setHistoryState` (`packages/db/src/history-repo.ts:378`) **no tiene llamadores**. Las 814 conversaciones siguen en `pending`. VERIFICADO. (El diagnóstico D25 del 5 de diciembre ya lo señalaba.)
- Impacto: cualquier insignia por conversación es siempre "pendiente".

### Bloque 6. Estados y contadores

**D17. (A) Los contadores no se conciliran y la UI mide cosas distintas.**
- Evidencia de UI: "Conversaciones completas 15 / 815" sale de `chatsComplete / chatsTotal` (`history-import-panel.tsx:178`). "Mensajes importados" sale de `progress.messagesImported` (línea 131), que es el contador `messages_imported` del gateway (`store.increment`).
- Tres cifras para la misma magnitud: `messages_imported` = 26.481 (cuenta también ediciones, revocaciones y avisos de cifrado); suma por chat = 26.360 (solo variante `msg` insertada); núcleo = 26.585. VERIFICADO. La diferencia de 121 entre las dos primeras no está explicada: la cuenta de elementos `done` no coincide con la suma por chat, y no hay ninguna comprobación que lo detecte.
- Impacto: "15/815" dice que 800 chats no están completos, pero la mayoría ya tiene mensajes. "Mensajes importados" incluye avisos de cifrado y no cuenta medios (0).

**D18. (A) Los avisos de cifrado se guardan como mensajes de conversación.**
- Evidencia: 2.131 mensajes de tiempo real con texto "Aviso de sistema (ciphertext): No matching sessions found for message" en la cola; 2.142 en el núcleo. Además, 1.997+ avisos de historia (`futureproof`, `e2e_encrypted`, `tipo_224`, etc.). Total de `system` en el núcleo: 4.139 (15,6 % de los mensajes). VERIFICADO.
- Impacto: ensucian la conversación y las cifras. Son un síntoma de sesión (D19), no contenido.

### Bloque 7. Sesión y seguridad

**D19. (C) Los fallos de descifrado indican pérdida de sesiones Signal tras cambios de dispositivo.**
- Evidencia: `me.id` cambia en cada emparejamiento: `…:37@s.whatsapp.net` (5 dic 23:18Z), `…:38` (6 dic 01:27Z), `…:39` (6 dic 12:18Z). Los errores `SessionError: No matching sessions found` (2.129 líneas de log) se concentran en chats `@lid` con `fromMe: true`. VERIFICADO en log.
- Causa: **SUPUESTO** (fuerte) que cada emparejamiento crea un dispositivo nuevo y las sesiones de cifrado con los contactos no se transfieren; los mensajes recibidos antes del reemparejamiento no se pueden descifrar. Esto explicaría por qué la mayoría de mensajes de tiempo real son avisos de cifrado.

**D20. (A) El borrado de sesión depende de heurísticas y de un contador no auditable.**
- Evidencia de código: `esDesvinculacionConfirmada` devuelve **true** si el `stream:error` 401 no trae hijo `conflict` (socket.ts). Es decir, un 401 sin motivo se trata como desvinculación y borra credenciales (`resetSession` hace `fs.rm` del directorio de sesión). VERIFICADO.
- Evidencia de log: 52 cierres 401 con razón "Connection Failure" clasificados como `session_closed`. Como solo hubo 2 `gateway.session_reset`, esos 52 cierres probablemente son de versiones anteriores del código. **SUPUESTO**.
- Reset de las 04:03:05Z: lo ejecutó el proceso pid 1753285, que arrancó sobre las 02:18Z. El log solo contiene **un** cierre 500 antes del reset (`Stream Errored (ack)`), y la regla vigente exige tres seguidos (`status500 >= 3`). O el proceso corría código anterior, o el contador no es auditable. VERIFICADO el hecho; la explicación es SUPUESTO.
- Hay copias de seguridad de la sesión (`backup-sesion-rota-…`, `backup-antes-emparejamiento-limpio-…`), así que el daño se pudo deshacer, pero el diseño borra antes de confirmar.

**D21. (M) El reinicio del gateway no carga el código nuevo.**
- Evidencia: el proceso en marcha pid 2630405 arrancó a las 07:18 (hora local, 12:18Z). `src/history/service.ts` se modificó a las 07:29 local. Por tanto el cambio de orden de recencia del backfill **no está activo en memoria**. VERIFICADO con `ps -o lstart` y `stat`.
- Impacto: los cambios de código creen estar aplicados cuando no lo están.

### Bloque 8. Otros defectos

**D22. (M) Los medios no llegan: 0 de 26.585 mensajes.**
- Evidencia: `mapper.ts` clasifica imagen, vídeo, audio, documento y sticker, y encola `media` si hay que descargar. En la cola y en el núcleo no hay ningún medio. VERIFICADO.
- Causa: **SUPUESTO** (dos opciones: el teléfono no envía medios en la sincronización, o todos los medios de tiempo real llegan como aviso de cifrado, D19). No se ha inspeccionado un `WAMessage` crudo de medio. Es un hallazgo que bloquea el objetivo "historial completo" y debe investigarse antes de cualquier rediseño de medios.

**D23. (B) `sendMessage` construye un JID con dominio inexistente.**
- Evidencia: `BaileysClient.sendMessage` añade `@s.us` cuando el JID no contiene `@` (socket.ts). El dominio correcto de usuario es `@s.whatsapp.net`. VERIFICADO en código. Impacto: **latente**, solo si el núcleo envía JID sin dominio.

**D24. (B) La clasificación de errores de envío por subcadena es frágil.**
- Evidencia: `Gateway.classifyError` marca `INVALID_RECIPIENT` si el mensaje contiene "403", "invalid" o "not registered". VERIFICADO en código. Un error de red que incluya "403" se trata como destinatario inválido.

**D25. (B) Nombres de rutas confusos.**
- Evidencia: `CORE_PATHS.events` (`/api/webhooks/baileys-gateway`, para inbound y health) y `CORE_PATHS.historyEvents` (`/api/gateway/events`, para historial) tienen nombres parecidos y responsabilidades distintas. VERIFICADO en código (protocol.ts).

**D26. (M) Configuración dual de base de datos.**
- Evidencia: `apps/web/.env.local` dice `DB_DRIVER=postgres` y `DATABASE_URL=postgres://…@localhost:5432/agency`. El proceso de la app (pid 2597734) tiene `DB_DRIVER=pglite` y `PGLITE_DATA_DIR=/home/…/.pglite-data`. Hay un Postgres activo en el puerto 5432 que la app no usa. VERIFICADO.
- Impacto: cualquier herramienta que lea `.env.local` apunta a una base que no es la de la app. Esto fue el motivo de que la primera consulta devolviera otros datos.

### Bloque 9. Orden visible de los mensajes

**D27. (C) La conversación se muestra en orden incorrecto: `seq` sigue la inserción y la reconstrucción por fecha nunca se ejecuta.**
- Evidencia de código: `messages.findByConversation` ordena por `seq` ascendente (`packages/db/src/repositories.ts:321`). `seq` se asigna al insertar (`reserveSeqForHistory`). La función que lo corrige, `reorderConversationHistory` (packages/core/src/use-cases/history.ts:364), solo se usa en tests (`history-order.test.ts`): ningún flujo de producción la llama. VERIFICADO.
- Evidencia de datos (copia de `.pglite-data`): en 488 conversaciones, 22.328 de 25.768 pares consecutivos por `seq` tienen `occurred_at` invertido. En una conversación de muestra, `seq` 1 es el mensaje de las 16:23 del 5 de diciembre y `seq` 12 es de las 14:21 del mismo día: la conversación aparece de más reciente a más antigua dentro de la lista que la UI recorre en orden ascendente. VERIFICADO.
- Impacto: el orden visible de la conversación es incorrecto para la mayoría de los chats con historial importado. Es el síntoma que más directamente percibe el usuario.
- Origen: el plan `docs/08-plan-historial-completo.md:69-71` recomendaba reconstruir `seq` "al terminar la carga". La decisión se tomó y no se cableó (ver sección B).

---

## B) ¿Por qué el diseño acabó así?

**Respuesta corta:** se construyó la tubería completa (cola, lanes, backfill por chat, reintentos) sobre una primitiva que nunca se había validado con una cuenta real: que WhatsApp responda a `fetchMessageHistory`. Todo lo demás se diseñó como si esa respuesta llegara. Los defectos de orden, de identidad y de contadores son consecuencia de decisiones tomadas en el plan, que quedaron diferidas o sin cablear.

**Historial de decisiones (con fecha y evidencia):**

1. **2 de diciembre (commit `7e77b39`, "sincronización sin pasos manuales").** Es el único commit que toca `apps/gateway-baileys/src/history` (`git log --oneline -- …`). Todo el subsistema entró en un solo commit, sin registro de decisiones. Desde entonces hay cambios sin commit (el `git status` inicial muestra decenas de ficheros modificados), así que el rastro de decisiones se perdió.
2. **Plan `docs/08-plan-historial-completo.md`.** Fija el objetivo "tan completo como WhatsApp Web" (línea 7), reconoce el riesgo de cuenta (27), recomienda reconstruir `seq` "al terminar la carga" (69–71) y difiere la vinculación LID (153, 220). Pero la reconstrucción nunca se llamó: `reorderConversationHistory` (packages/core/src/use-cases/history.ts:364) solo tiene tests. **Decisión mal ejecutada:** se especificó y no se cableó.
3. **Diseño de la cola (2 dic).** La regla "un fallo de infraestructura no gasta intento" se escribió sin límite total (D01). **Decisión mal tomada:** no distingue transitorio de determinista.
4. **Ritmo (plan §6, línea 158).** Se definió por bloque (1–3 s) y no por presupuesto de cuenta (D08). **Decisión mal tomada:** el riesgo de WhatsApp depende del volumen total.
5. **Baileys 6 "sin cambios (deuda)" (plan línea 277).** Se decidió no validar la versión con cuenta real. Eso dejó la ruta ON_DEMAND sin prueba (D07, D10). **Decisión mal tomada:** la prueba se pospuso.
6. **5 de diciembre (`diagnostico-y-plan-whatsapp`).** Ya identifica D24 (LID sin mapeo), D25 (`history_state` pendiente) y D28 (timeouts ON_DEMAND). El plan de estabilización se centró en la pausa y la conexión, y los puntos de identidad y de estado quedaron sin ejecutar.
7. **6 de diciembre.** Se reordenó la cola a mano (valores ordinales, D03) y se añadió la reanudación al reconectar. El plan de experimentación (`plan-experimentacion-historial-2026-12-06.md`) propone por fin validar ON_DEMAND (H1–H7), **después** de haber construido todo lo que depende de esa respuesta.

**En una frase:** el diseño empezó por la implementación y dejó la validación de WhatsApp para después; cada vez que se encontró un síntoma, el arreglo se aplicó al síntoma (cola, pausa, orden manual) y no a la primitiva que falla.

---

## C) Arquitectura objetivo

### C.1 Principios

1. **Verificar la primitiva antes de construir encima.** Ninguna cola de backfill sin una prueba que demuestre respuesta de WhatsApp en la cuenta del usuario.
2. **Separar lo que WhatsApp empuja de lo que se pide.** La sincronización inicial es un flujo de entrada (lotes FULL/RECENT); el ON_DEMAND es una petición por chat con presupuesto.
3. **Identidad antes que contenido.** Un chat es una persona (LID y número unidos), no un JID.
4. **Una unidad de trabajo por chat, con estado explícito.** No un elemento por mensaje mezclado con medios y backfill.
5. **Ningún reintento sin límite.** Todo fallo tiene un contador, un tope y un estado terminal visible (`sin respuesta`, `error`, `cuarentena`).
6. **El progreso se deriva, no se empuja.** El número que ve el usuario sale de una consulta sobre el estado real, no de un contador que se suma.
7. **El orden lo decide el núcleo por fecha, no por inserción.**

### C.2 Modelo de datos

**Gateway (SQLite):**

- `chat_jobs` (una fila por chat, identidad canónica): `chat_key` (LID o número, con `alias_jid` si se conoce), `kind`, `recency_rank` (posición por última actividad, con desempate estable), `cursor_key`, `cursor_ts_s` (solo segundos; nunca mezclar), `state` ∈ {`pending`, `requesting`, `importing`, `complete`, `no_response`, `error`, `limit_reached`, `quarantined`}, `attempts_timeout`, `next_eligible_at_ms`, `last_error`.
- `ingest_queue` (solo para durabilidad del flujo de entrada, sin lógica de backfill): `event_id` (clave natural), `payload`, `status`, `attempts`, `next_attempt_at_ms`. Un contador de intentos de infraestructura con tope. Al superarlo, cuarentena.
- `media_queue` separada, con su propio lane y prioridad más baja.
- `meta` para contadores que se recalculan, no que se suman.

Regla: **todos los tiempos en ms**. Los `oldest_ts` se convierten en la frontera (una sola unidad).

**Núcleo (Postgres o PGlite):**

- `conversations.history_state` se calcula desde el progreso del chat (o se elimina y se consulta).
- `messages.seq` se reconstruye por `occurred_at` al cerrar cada bloque de un chat (`reorderConversationHistory` cableado).
- Identidad: `channel_identities` con `(channel, lid, phone)` y resolución mediante `remoteJidAlt` y `signalRepository.lidMapping`. Un contacto por persona, con `phone_e164` cuando se conoce.

### C.3 Prioridad y ritmo

- **Prioridad por recencia:** el orden de cola es `recency_rank` (última actividad del chat). Los chats con actividad en los últimos 30 días van primero.
- **Límite de alcance por defecto:** los N chats más recientes (N configurable, p. ej. 100) y el resto solo bajo demanda cuando el usuario abre el chat. **Propuesta, sujeta a H7** (cobertura de la sincronización inicial sin ON_DEMAND).
- **Ritmo:** una petición ON_DEMAND en vuelo a la vez; intervalo aleatorio de 20 a 60 s entre peticiones de chats distintos; presupuesto de peticiones por hora (p. ej. 30) con descanso de 30 min al agotarlo. **Propuesta, sujeta a H6** (ritmo sostenido sin errores de WhatsApp durante 30 min).
- **Fallo por chat:** timeout cuenta para ese chat, no para la cola. Tres timeouts → `no_response` con enfriamiento de 24 h. Un 401, 403, 429 o `conflict` detiene todo el flujo (cortacircuitos global).
- **Pausa automática:** solo por señales de WhatsApp (429, 403, conflicto), no por desconexiones de red.

### C.4 Qué sale de la cola y qué no

| Elemento | Hoy | Objetivo |
|---|---|---|
| Sincronización inicial (lotes) | En la cola de mensajes | Ingesta de entrada con su propio lane y tope de reintentos |
| ON_DEMAND por chat | En la cola de backfill | Máquina de estados por chat con presupuesto |
| Avisos de cifrado | Como mensajes | **Fuera del historial**: contador de diagnóstico |
| Avisos de sistema sin texto útil | Como mensajes | Solo los de grupo y cambio de número, con texto legible |
| Medios | En la misma cola | Pipeline aparte, bajo demanda o con prioridad baja |
| Ediciones y revocaciones | En la cola de mensajes | Mismo flujo, con clave natural incluyendo la variante |

### C.5 Progreso real por chat

La UI muestra cuatro cifras, todas derivadas:

- **Chats completos:** `state = complete`.
- **Chats en curso:** `state IN (requesting, importing)`.
- **Chats sin respuesta de WhatsApp:** `state = no_response`, con botón de reintento manual.
- **Mensajes importados:** `COUNT(DISTINCT provider_message_id)` en el núcleo, por origen (historial o tiempo real). Nunca un contador sumado.

Los chats `no_response` se explican en la UI con el texto "WhatsApp no ha devuelto mensajes de este chat", no con "parcial".

### C.6 Qué se elimina

- Contador `messages_imported` como fuente de la UI.
- Reintento infinito por `release()` en fallos de infraestructura.
- Reactivación automática de `partial` en cada reconexión (D06).
- Borrado de sesión ante un 401 sin motivo confirmado (D20): cuarentena con copia, no `fs.rm`.
- Ordinales en `next_attempt_at` (D03).
- Avisos de cifrado como mensajes (D18).
- Envío de JID con `@s.us` (D23).
- `history_state` sin escritor (D16), salvo que se recalcule.

---

## D) Plan por fases con criterios de aceptación

Cada fase se cierra solo si su criterio se cumple en la copia de la base (y en el gateway solo con permiso explícito).

**Fase 0. Diagnóstico de WhatsApp (sin cambiar el flujo).** Riesgo bajo, requiere cuenta de prueba.
- Ejecutar H1–H7 según `plan-experimentacion-historial-2026-12-06.md`, con sus reglas de seguridad (máximo 3 peticiones por experimento, parar ante 401/403/429/`conflict`, copia del gateway, nunca sobre el gateway del usuario sin permiso).
- Registrar el ACK de la petición PDO y el `peerDataRequestSessionId` de cada respuesta.
- **Aceptación:** tabla de respuesta por tipo de chat (`@lid`/número) y antigüedad, con causa identificada o descartada para H1–H3. Sin esto no se implementa la Fase 2.

**Fase 1. Estabilizar la base de la cola (sin cambiar la estrategia).**
- Tope de intentos de infraestructura por elemento y cuarentena (D01); evento por evento en la ingesta (D02); normalizar `next_attempt_at` a ms y eliminar ordinales (D03); cablear `reorderConversationHistory` tras cada bloque (D27).
- **Aceptación en la copia:** 0 elementos con `next_attempt_at < 1e12`; 0 elementos con más de 10 reintentos de infraestructura; `seq` coincide con `occurred_at` en todas las conversaciones (0 pares invertidos, hoy 22.328).

**Fase 2. Identidad.**
- Resolver LID ↔ número con `remoteJidAlt` y `lidMapping`; un contacto por persona; `phone_e164` rellenado cuando se conozca (D11).
- **Aceptación:** test con fixtures que contengan `remoteJidAlt`; en la copia, el número de chats `@lid` sin teléfono baja de forma medible, y el número de contactos duplicados también.

**Fase 3. Estrategia de carga (solo si la Fase 0 da respuesta).**
- Presupuesto, ritmo y cortacircuitos del C.3; un chat por petición; prioridad por recencia.
- **Aceptación:** 30 min con gateway conectado y cuenta de prueba: 0 errores 401/403/429/conflict; cobertura de los N chats más recientes igual o superior al 80 %, con el criterio de decisión del plan de experimentación.

**Fase 4. Progreso y control.**
- Progreso derivado de `chat_jobs` (C.5); orden de control con acuse de recibo (D15); eliminar `messages_imported` como fuente de la UI.
- **Aceptación:** pausar y reanudar con la respuesta HTTP cortada a propósito conserva la orden; las cifras de la UI coinciden con la consulta SQL sobre la copia.

**Fase 5. Medios.**
- Investigar D22 con un `WAMessage` crudo de medio antes de diseñar nada. Pipeline separado con prioridad baja.
- **Aceptación:** en un chat de prueba con medios conocidos, los medios se importan o queda un motivo explícito por cada uno.

**Fase 6. Sesión y seguridad.**
- Cuarentena en lugar de borrado (D20); auditar el contador de 500 con log por cierre; aviso de avisos de cifrado como diagnóstico (D18).
- **Aceptación:** un 401 sin motivo confirmado deja la sesión intacta y genera una copia; se puede reproducir con el log.

---

## Decisiones que necesita el usuario

1. **Alcance:** ¿importar todo el historial de los 800 chats, o los N más recientes y el resto bajo demanda? Recomendación: N más recientes y bajo demanda, hasta que la Fase 0 demuestre que WhatsApp responde.
2. **Baileys:** ¿mantener 6.17.16 o probar 7.x en la copia de experimentos? Recomendación: no migrar sin la Fase 0 hecha con la versión actual.
3. **Datos actuales:** los 94 elementos atascados, los 793 ordinales y los avisos de cifrado se pueden limpiar solo con su permiso explícito. No se ha tocado nada.
4. **Reinicio:** el gateway en marcha no tiene el cambio de recencia (D21). Hay que reiniciarlo para que se aplique; no lo he hecho.

---

## Notas de método y límites

- Copias de trabajo: `/tmp/eval-arq/` contiene `history.sqlite` (con sus WAL), una copia de `.pglite-data` y `.url`, que tiene la URL de la base de desarrollo con credenciales. Esas copias contienen textos de mensajes y números de teléfono. Conviene borrarlas cuando no hagan falta.
- Las horas del log son UTC (`Z`). La hora local del sistema es UTC-5. Las cifras de "04:03" y "02:23" están convertidas a UTC.
- La búsqueda web es contexto: los resultados describen sobre todo Baileys 7.x y no se aplican directamente a 6.17.16.
- No se ha podido determinar la causa exacta de: los 503 iniciales (D14), el fallo del evento envenenado (D02), la ausencia de medios (D22) y la pérdida de sesiones (D19). Todas están marcadas como SUPUESTO.
