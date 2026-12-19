# Auditoría del flujo de sincronización actual

Fecha: 2026-12-19. Rama: `feat/motor-agentes-mcp` (HEAD `db69cfd`). Documento de referencia: `docs/estrategia-sincronizacion-determinista.md`, secciones 1, 2 y 8.

## Alcance y limitaciones

- Auditoría de solo lectura. No se ha modificado código ni base de datos. No se han ejecutado tests ni se ha contactado con WhatsApp: todo lo afirmado sale de leer el código. Lo que es inferencia se marca como tal.
- `apps/gateway-baileys/src/history` no tiene cambios locales, así que la auditoría refleja el HEAD. `apps/gateway-baileys/src/index.ts` sí tiene cambios sin commitear que no se han revisado.
- Las copias de código bajo `.claude/worktrees/` no se han auditado.
- Constantes por defecto según `apps/gateway-baileys/src/config.ts`. Si el entorno de producción las sobrescribe, cambian las cifras.
- Verificación de un comportamiento de Baileys: `node_modules/@whiskeysockets/baileys` 7.1.1, `lib/Utils/process-message.js:470-476`.

Constantes que intervienen (por defecto):

| Constante | Valor | Fichero |
|---|---|---|
| Reenvío: espera de respuesta (`responseTimeoutMs`) | 120 s | config.ts:140 |
| Descarga / petición de reenvío (`mediaDownloadTimeoutMs`) | 300 s | config.ts:145 |
| Ventana de retención de medios (`mediaRetentionMs`) | 30 días (0 la desactiva) | config.ts:143 |
| Intentos por elemento (`maxAttempts`) | 5 | config.ts:137 |
| Backoff (`backoffBaseMs` / `backoffMaxMs`) | 2 s / 15 min | config.ts:138-139 |
| Concurrencia de medios / de chats | 6 / 1 | config.ts:132, 129 |
| Límite de subida por PUT | 60 s | media.ts:21 |

---

## Resumen de los 5 desvíos principales

1. **Medios fuera de la ventana de 30 días cierran sin pedir reenvío** (`service.ts:786-789`). Alto. La estrategia (§8) ya lo marca: 2.484 medios.
2. **Medio sin URL cierra sin reenvío** (`service.ts:778-781`). Alto.
3. **Un fallo de descarga distinto de 403/404/410 nunca pide reenvío** y acaba en `error_descarga` tras 5 intentos (`service.ts:796-799`, `1009-1015`). Alto.
4. **Chat sin ancla entrante se cierra sin recorrer**. El recorrido desde mensaje propio solo existe en un script manual (`service.ts:435`, `505-506`, `557-561`; `store.ts:418-470`). Alto.
5. **Nombre de contacto: gana el primer nombre real**, no la prioridad agenda > pushName. Lo aplica el núcleo (`packages/core/src/use-cases/contact-completion.ts:26`). Alto.

Además: no existe el informe de autocomprobación (sección E) y las reparaciones de datos se hacen con scripts sueltos (tabla F, filas 19-20).

---

## A. Medios

### A.1 Todos los caminos por los que un medio termina

| # | Camino | Condición exacta | ¿Pide reenvío? | Estado final | ¿Incumple el principio 1? |
|---|---|---|---|---|---|
| A1 | Mapeo: contenido no reconocido (p. ej. nota de video `ptvMessage`) | Ninguna clave de `mediaSpec` coincide (`mapper.ts:139-146`); cae en `unsupported` (`mapper.ts:368`) | No | Mensaje `unsupported`; el medio nunca se descarga | Sí, si el tipo es un medio |
| A2 | Mapeo: tamaño declarado mayor que el límite | `fileLength > maxMediaBytes` (`mapper.ts:157-160`) | No | `unavailableReason=demasiado_grande`; sin cola; no suma `media_unavailable` | Sí (atajo sin cola) |
| A3 | Mapeo: edición con medio | Protocolo tipo 14 con medio (`mapper.ts:324-330`) | No | `edicion_sin_descarga`; sin cola | Sí |
| A4 | Cola: sin URL ni `thumbnailDirectPath` | `tieneUrlDeDescarga` es false (`service.ts:778-781`; `mapper.ts:80-86`) | No | `sin_url_en_historial`; suma `media_unavailable` | Sí |
| A5 | Cola: antigüedad | Mensaje más antiguo que 30 días (`service.ts:786-789`, `865-870`) | No | `fuera_de_retencion`; suma `media_unavailable` | **Sí, el principal** |
| A6 | Descarga correcta, pero tamaño real mayor que el límite | `service.ts:815-818` | No | `demasiado_grande` | Sí |
| A7 | Descarga 403/404/410 y el teléfono no responde | `requestResend` devuelve null a los 120 s (`service.ts:873-881`, `812`) | Sí, una vez | `telefono_sin_medio`; sin reintento | No en el pedido. La etiqueta no coincide con la estrategia |
| A8 | Descarga 403/404/410, el teléfono responde, la segunda descarga falla | `service.ts:802-811`, `812` | Sí | `expirado_en_whatsapp` | No en el pedido |
| A9 | Descarga 403/404/410 y `requestPlaceholderResend` lanza error no de infraestructura | `service.ts:889-891` → `handleFailure` (`997-1023`) | Sí, en cada intento | `error_descarga` tras 5 intentos (`1009-1015`) | Parcial: pide, pero el motivo final no es el de la estrategia |
| A10 | Descarga con cualquier otro error (5xx, 429, sin código, fallo de descifrado) | `service.ts:796-799` lanza el error → reintento con backoff (`1018`) → dead (`1009`) → `publicarMedioFallido` (`1015`, `1032`) | **No** | `error_descarga` | **Sí** |
| A11 | Descarga con tiempo límite (300 s), socket caído o error de infraestructura en la subida | `conLimite` (`service.ts:859-861`) o `InfraError` (`media.ts:43-49`) → `handleFailure` infra (`1000-1007`) → `release` (`store.ts:227-233`) | No | **Ninguno.** Vuelve a pendiente sin gastar intento y sin tope | **Sí, no tiene estado final** |
| A12 | Subida con error no de infraestructura | `media.ts:86-88` y `service.ts:834-841` → mismo camino que A10 | No | `error_descarga` | Sí |
| A13 | Éxito | Descarga + tamaño correcto + subida (`service.ts:842-846`) | No | Objeto guardado | No |

### A.2 Lectura de la tabla

- **Por tipo:** imagen, vídeo, audio, documento y sticker comparten el mismo camino. Las diferencias por tipo son A1 (`ptvMessage` no está en `mediaSpec`) y A3 (ediciones con medio).
- **Por antigüedad:** solo existe A5 (`service.ts:786-789`). El resto de caminos no depende de la fecha.
- **Caminos que no piden reenvío y que la estrategia exige que lo pidan:** A2, A3, A4, A5, A6, A10, A12. A11 no llega nunca a estado final.
- **Un medio en cola se reenvía solo por 403/404/410** (`service.ts:111`, `799`). Cualquier otro fallo de descarga no pide reenvío.
- **Contadores incompletos:** `media_unavailable` solo se suma en `cerrarSinMedio` (`service.ts:850-855`). No se suma en A2, A3 ni en el cierre por dead (`service.ts:1029-1036`). La autocomprobación contará menos de lo que pasa.

---

## B. Reenvío al teléfono

- **Cómo se pide:** `requestResend` (`service.ts:873-898`) llama a `requestPlaceholderResend` (`socket.ts:402-404`, que delega en Baileys). La petición va envuelta en `conLimite` con `mediaDownloadTimeoutMs` (300 s, `service.ts:889-891`). Solo se pide cuando la descarga falla con 403/404/410 (`service.ts:799-801`).
- **Cómo llega la respuesta:** Baileys la emite como `messages.upsert` con `type: 'notify'` (`process-message.js:470-476`). `socket.ts:261-270` la trata como no texto y la envía a `onRealtime`. `gateway.ts:85` la pasa a `captureRealtime` (`service.ts:381-384`), que llama a `deliverResend` (`service.ts:900-905`). Se empareja por `key.id`.
- **Tiempo límite:** `responseTimeoutMs` = 120 s (`config.ts:140`), contado desde que se pide (`service.ts:878-881`). Al vencer, la respuesta es null y el medio se cierra como `telefono_sin_medio` (`service.ts:812`).
- **Reintento:** no hay reintento del reenvío tras el timeout. Si `requestPlaceholderResend` lanza un error que no es de infraestructura, el elemento completo se reintenta (hasta 5 intentos) y cada intento vuelve a pedir reenvío. Si el fallo es de infraestructura (socket), se libera sin límite (A11).
- **Si el teléfono no responde:** estado final `telefono_sin_medio` a los 120 s, sin reintento.
- **Respuesta tardía (inferido, no reproducido):** `deliverResend` no encuentra espera (`service.ts:900-905`). Al reencolar, `enqueue` usa `INSERT OR IGNORE` con la clave natural (`store.ts:174-183`), así que no reabre el elemento. La respuesta se pierde.
- **Cuota o lote:** ninguno. Solo limita la concurrencia del carril de medios (`mediaConcurrency` = 6, `config.ts:132`).
- **Orden de magnitud (estimación, no medición):** si el teléfono no respondiera nunca, 2.484 medios con 6 carriles y 120 s por petición tardarían en el peor caso 2.484 / 6 × 120 s ≈ 13,8 h.
- **¿Hay límites que impidan pedir reenvío de medios antiguos?** Sí, tres:
  1. `beyondMediaRetention` (`service.ts:786-789`, `865-870`) con 30 días por defecto (`config.ts:143`). Un test fija el comportamiento (`test/service.test.ts:452-453`).
  2. Solo 403/404/410 disparan el reenvío (`service.ts:111`, `799`).
  3. Sin URL no se pide reenvío (`service.ts:778-781`).
  Además, el mapper impide encolar medios con tamaño declarado mayor que el límite (`mapper.ts:157-160`).

---

## C. Nombres

### C.1 Fuentes

**Gateway**
- Agenda (`address_book`) y pushName (`push_name`) desde `contacts.upsert` y desde `messaging-history.set` (`socket.ts:272-285`), filtrados por `contactNamesOf` (`contact-names.ts:35-49`).
- Nombre del chat desde `messaging-history.set` (`service.ts:348-353`), filtrado con `esNombreUtil`. Se guarda en `history_chats.display_name` (`store.ts:505-512`).
- `message.pushName` se usa solo para el remitente del mensaje (`mapper.ts:356`). No es fuente de nombre de contacto ni de chat.
- Tabla `history_names` (`store.ts:103-106`), con `source IN ('address_book','push_name')`.

**Web**
- Núcleo, ingesta de historial: `packages/core/src/use-cases/history.ts:159-160` (nombre del chat) y `history.ts:221-227` (`historyContactName`: nombre del chat, luego pushName del remitente en chats individuales entrantes, luego `(sin nombre)`).
- Escritura del chat: `packages/db/src/repositories.ts:180` y `packages/db/src/history-repo.ts:178`.
- Escritura del contacto: `packages/core/src/use-cases/contact-completion.ts:26` (también en el camino en vivo, `packages/core/src/use-cases/messaging.ts:379`). Creación en `packages/db/src/transactions.ts:212`. Upsert completo en `packages/db/src/repositories.ts:725`.
- Reglas de "nombre real": `packages/db/src/nombre-whatsapp.ts:16-25` (`nombreRealWhatsapp`) y `packages/core/src/identity.ts:66-72` (`esNombreProvisional`).
- Presentación: `apps/web/src/lib/contacto-nombre.ts:7-9` muestra el teléfono si no hay nombre real. Así se cumple "no mostrar (sin nombre)".
- Escritura directa fuera de la pasada: `apps/web/src/lib/nombres/normalizar-nombres.ts:134-137` y el script `apps/web/scripts/normalizar-nombres.ts`.

### C.2 Regla de prioridad real

- **Gateway (`chatNameOf`, `service.ts:627-633`):** agenda > nombre del chat (si es nombre) > pushName guardado > null. El nombre se fija al encolar el evento (`mapper.ts:245`).
- **Gateway (`upsertNames`, `store.ts:519-534`):** la agenda sustituye al pushName, y un pushName nunca sustituye a la agenda (`store.ts:523`).
- **Web, contacto:** el primer nombre real gana. Solo se reemplaza si el nombre actual es provisional (`contact-completion.ts:26`). Por tanto, un pushName guardado antes nunca se sustituye por la agenda.
- **Web, chat:** el último nombre real gana (`repositories.ts:180`, `history-repo.ts:178`).

Las dos reglas de la web son distintas. La estrategia (§2.3) pide elegir "el mejor nombre disponible", y en la web no hay ninguna prioridad.

### C.3 ¿Existe "un nombre real nunca se sustituye por uno provisional"?

Sí, en cuatro sitios:
- Gateway: `store.ts:529` (`if (!esNombreUtil(name)) continue;`), `service.ts:352` (el nombre de chat provisional llega como null, y `COALESCE` lo conserva en `store.ts:505-512`) y `service.ts:631`.
- Base web: `repositories.ts:180` y `history-repo.ts:178` (`coalesce(nombreRealWhatsapp(nuevo), existente)`).
- Núcleo: `contact-completion.ts:26` (`esNombreProvisional`).

### C.4 ¿Qué pasa si llega un nombre provisional después de uno real?

Se ignora en todas las capas: el gateway no lo guarda (`store.ts:529`), la base conserva el real (`repositories.ts:180`, `history-repo.ts:178`) y el núcleo no completa el contacto (`contact-completion.ts:26`). La excepción es que el objeto en memoria del núcleo (`history.ts:159-160`) lleva el provisional hasta que pasa por la base, que lo filtra.

### C.5 Otros hallazgos de nombres

- **Cuatro reglas de "nombre real" distintas.** `esNombreUtil` (`contact-names.ts:26-33`) acepta la marca `(sin nombre)`. `nombreRealWhatsapp` la rechaza (`nombre-whatsapp.ts:18`). `esNombreProvisional` (`identity.ts:66-72`) no considera provisional un número de teléfono. Las tres deberían ser una sola función.
- **El nombre se congela al encolar.** `mapper.ts:245` y `store.ts:505-512` fijan el nombre en el momento de encolar. Un evento de medio puede publicarse después (carril distinto, concurrencia 6) y, como la web aplica "último real gana" (`repositories.ts:180`), puede pisar un nombre mejor. Es inferencia del código, no reproducida.
- **Upsert de contacto con nombre vacío.** `repositories.ts:725` (`set: { ...values }`) sobrescribe `display_name` con `""` si el objeto llega sin nombre real. Hoy solo lo llaman `live-container.ts:402` y el propio `completeContactFromInbound`, que pasa el nombre actual: riesgo bajo.
- **La etapa de nombres no está en la pasada.** Es un script (`apps/web/src/lib/nombres/normalizar-nombres.ts`) que escribe directamente en `contacts` y `conversations` (`134-137`). La estrategia (§8) pide sustituirlo.

---

## D. Historial (backfill)

### D.1 Estados

- **Chat** (`store.ts:93`): `pending` | `importing` | `complete` | `partial`. No tiene columna de motivo.
- **Elemento de cola** (CHECK de `history_queue`): `pending` | `running` | `done` | `dead`. Los intentos están en `attempts`.
- Los estados de la estrategia (`pidiendo`, `recibido_lote`, `error_red`, `completo_segun_whatsapp`) no existen como tales. Equivalencias: `pidiendo` ≈ `running`; `error_red` ≈ `retryLater` con backoff (`service.ts:1018`); `completo_segun_whatsapp` ≈ `complete` sin causa.

### D.2 Ruta completa de un chat

1. **Creación.** `ensureChat` (`store.ts:505`) desde `captureSync` (`service.ts:352`), `enqueueMessage` (`service.ts:459`) o `anchorRealtime` (`service.ts:415`). Estado inicial `pending`.
2. **Cursor.** `anchorCursor` (`service.ts:433-447`) solo avanza con mensajes entrantes (`service.ts:435`). Un mensaje propio nunca es ancla. La estrategia (§2.1) pide usar el mensaje propio más antiguo cuando no hay entrante.
3. **Disparo del backfill:**
   - a. Sincronización: `markSyncComplete` (`service.ts:484-494`) cuando llega `isLatest` (`372-373`) o tras 30 s sin lotes (`475-482`). Después, `enqueueBackfillForPending` (`502-511`): con cursor, encola `backfill_chat` (`509`); sin cursor, pasa a `complete` (`505-506`, regla A).
   - b. Ancla realtime: `enqueueBackfillIfPending` (`519-531`): si está `pending` con cursor, encola (`524`). Si está `complete` sin backfill, `reopenUnwalkedChat` (`528`; `store.ts:396-416`) lo pasa a `pending`.
   - c. Reconciliación: `reconcile("apply")` al arrancar (`service.ts:217`) y cada hora (`218`). `reconcileChats` (`reconcile.ts:124-232`) solo mira chats `complete` (`132`), salta los que tienen elementos pendientes (`134-136`) y los que no tienen cursor. Para los que fallan, `reopenChat` (`store.ts:472-500`; `reconcile.ts:212`).
   - d. Reconexión: `noteConnected` (`service.ts:388-397`) → `reviveFailedBackfill` (`store.ts:261-273`) reabre los `partial` por `dead`.
   - e. Control: `retry_failed` (`service.ts:1085-1088`).
   - f. Fuera del servicio: `scripts/encolar-backfill.ts` (regla A) y `scripts/encolar-backfill-propio.ts` (grupo B, vía `ownAnchorCandidates` y `reopenOwnAnchored`, `store.ts:418-470`). Ninguno se llama desde el servicio.
4. **Recorrido** (`backfillStep`, `service.ts:537-621`), carril `backfill` con concurrencia 1:
   - Chat inexistente o `complete`: el elemento pasa a `done` (`546-549`).
   - Límite de profundidad alcanzado: `partial` (`551-556`).
   - Sin cursor: `complete` (`557-561`).
   - Petición `fetchOlder` con cursor en segundos (`566-589`). Si WhatsApp responde 429 o 403, pausa automática y `InfraError` (`583-587`; `rate-guard.ts:32-36`).
   - Espera de la respuesta (`awaitOnDemand`, `726-745`): timeout de 120 s, que es error no de infraestructura, así que reintenta con backoff hasta 5 veces (`1018`) y luego `dead` → chat `partial` (`1011-1013`).
   - Avance del cursor solo con mensajes que tienen timestamp y que son entrantes, o propios si el cursor es propio (`598-607`).
   - Sin mensajes que avancen, o sin avance del cursor → `complete` (`610-616`). Esto cubre la respuesta vacía, pero también una respuesta con mensajes que no avanzan (p. ej. todos propios con cursor entrante).
   - Si avanza → `requeue` con pausa de 1-3 s (`618-620`) → `importing`.
5. **Errores** (`handleFailure`, `service.ts:997-1023`): infraestructura → `release` sin gastar intento (`1000-1007`). Otro error → reintento con backoff y, al agotar 5 intentos, `dead` (`1009-1016`). Para `message` y `media`, el `dead` no cambia el estado del chat.

### D.3 ¿Todos los chats acaban en un estado final con causa?

**No.**
- `complete` se alcanza por tres caminos (sin cursor tras sync, sin cursor en backfill, respuesta sin avance) y no queda registrado cuál fue (`service.ts:505-506`, `557-561`, `610-616`).
- `partial` mezcla dos causas: límite de profundidad (`551-556`) y fallo agotado (`1011-1013`). Solo se distinguen por el estado del elemento de cola.
- Un mensaje o medio `dead` no cambia el estado del chat, que puede quedar en `complete`. La reconciliación no lo ve porque `messageIndex` cuenta solo `done` como esperado (`store.ts:379-381`).
- Un medio con errores de infraestructura repetidos (A11) no llega a `dead`. Mientras tanto, `progress()` sigue en `importing` (`service.ts:1104`).
- La reconciliación puede reabrir el mismo chat cada hora sin tope (`reconcile.ts:212`) si la base nunca admite su ancla.

---

## E. Autocomprobación

**No existe un informe automático al final de una pasada.** Lo que hay:

- `ReconcileSummary` (`reconcile.ts:124-127`): registra `history.reconcile_summary` con `checked`, `ok`, `failing`, `reopened`, `skippedNoCursor`, `skippedNoAnswer`, `scopeSuspect`. Solo cubre chats `complete` y sus anclas. Se ejecuta al arrancar y cada hora (`service.ts:217-218`). No es un informe de pasada: no tiene identificador, inicio, fin ni corte.
- `progress()` (`service.ts:1094-1118`): contadores de mensajes, medios subidos y no disponibles, chats por estado y cola muerta. Se envía al núcleo (`postProgress`, `service.ts:1153`). No desglosa por motivo.
- Comprobación de integridad al arrancar (`service.ts:203-209`, `integrity.ts`).
- Contador `chat_state_sin_conversacion` (`service.ts:651`).

Faltan, según la estrategia (§2.4 y §3.1): duplicados @lid/número (requiere núcleo), estados `status@broadcast` contados (hoy se omiten sin contar: `service.ts:349`, `355`), medios sin estado final, nombres provisionales con nombre real disponible, errores de nivel 50 por pasada (no hay contador junto a los `logger.error`), chats incompletos por motivo, y el corte temporal (ayer 00:00, §3).

**Lugar natural:** un nuevo módulo `apps/gateway-baileys/src/history/informe.ts` con una función pura `construirInforme({ store, reconcile, corte })`. Se persistiría en `history_meta` (clave `informe_pasada`, `store.ts` ya tiene `setMeta`) y se generaría:
- al terminar la cola de la pasada (`markSyncComplete`, `service.ts:484-494`, y el paso a `complete`/`partial` de `progress()`);
- tras cada `reconcile("apply")` (`service.ts:246-269`).
Las comprobaciones que necesitan la base web (duplicados, nombres) se piden al núcleo con una ampliación de `verifyChats` (`protocol.ts:189`).

---

## F. Tabla de desvíos

Impacto: **alto** = afecta a datos que el usuario ve o a la completitud; **medio** = afecta a la completitud o a la medición; **bajo** = higiene o contadores.

| # | Desvío | Fichero:línea | Impacto | Cambio mínimo |
|---|---|---|---|---|
| 1 | Medio fuera de ventana de 30 días cierra sin descargar ni pedir reenvío | `service.ts:786-789`; `config.ts:143` | Alto | Quitar el cierre previo. Contar `fuera_de_ventana` como métrica y seguir el camino normal. Cambiar `test/service.test.ts:452-453` |
| 2 | Medio sin URL cierra sin reenvío | `service.ts:778-781`; `mapper.ts:80-86` | Alto | Si no hay URL, ir a `requestResend`. Si no llega, motivo final |
| 3 | Fallo de descarga distinto de 403/404/410 no pide reenvío; tras 5 intentos, `error_descarga` | `service.ts:796-799`, `1009-1015`, `1029-1036` | Alto | Tras cualquier fallo de descarga (no de red), pedir reenvío. Reintentos solo para red |
| 4 | Chat sin ancla entrante se cierra `complete` sin recorrer (regla A) | `service.ts:505-506`, `557-561` | Alto | Ancla = mensaje propio más antiguo si no hay entrante (`cursorPropio` ya existe en `598`) |
| 5 | Recorrido del grupo B solo por script manual | `store.ts:418-470`; `scripts/encolar-backfill-propio.ts` | Alto | Llamar a `ownAnchorCandidates`/`reopenOwnAnchored` desde `markSyncComplete` (`service.ts:484-494`) y `reconcile` (`246-269`) |
| 6 | Prioridad de nombre de contacto: primer real gana; la agenda no sustituye al pushName | `packages/core/src/use-cases/contact-completion.ts:26` | Alto | Guardar la fuente del nombre (`agenda` > `chat` > `pushName`) y sustituir solo por una fuente de mayor prioridad |
| 7 | Chat: último real gana, contacto: primer real gana (dos reglas en la web) | `packages/db/src/repositories.ts:180`; `history-repo.ts:178`; `contact-completion.ts:26` | Alto | Una sola regla con prioridad (fila 6) aplicada a chat y contacto |
| 8 | Etapa de nombres fuera de la pasada: script que escribe `display_name` | `apps/web/src/lib/nombres/normalizar-nombres.ts:134-137`; `apps/web/scripts/normalizar-nombres.ts` | Alto | Sustituir por una etapa de nombres dentro de la pasada (fila 6) y retirar el script |
| 9 | Sin informe de autocomprobación al final de cada pasada | `service.ts:246-269` (solo log de `ReconcileSummary`, `reconcile.ts:124-127`) | Alto | Módulo `informe.ts` (sección E), llamado al cerrar la pasada |
| 10 | Errores de infraestructura sin tope: el elemento vuelve a pendiente sin gastar intento | `store.ts:227-233`; `service.ts:1000-1007`; `service.ts:859-861`; `media.ts:43-49` | Medio-alto | Contador de fallos de infraestructura por elemento, con tope (p. ej. 20) → `dead` con causa `infra_agotada` |
| 11 | Medio con error no de descarga o subida se cierra sin reenvío | `service.ts:834-841`; `media.ts:86-88`; `1009-1015` | Medio | Mismo cambio que la fila 3 para subidas |
| 12 | Fin de backfill `complete` sin causa; también con respuesta sin avance | `service.ts:598-616` | Medio-alto | Distinguir: respuesta vacía o menor que `blockSize` → `completo_segun_whatsapp`. Respuesta con mensajes que no avanzan → no cerrar |
| 13 | Chat `partial` mezcla límite y fallo; `complete` sin causa | `store.ts:93`; `service.ts:551-556`, `1011-1013`, `505-506` | Medio | Columna `motivo` en `history_chats` |
| 14 | Reconciliación no cuenta elementos `dead` y no tiene tope de reaperturas | `store.ts:379-381`; `reconcile.ts:132`, `212` | Medio | Contar `dead` como no resueltos. Tope de reaperturas por chat, con motivo final |
| 15 | Nombre congelado al encolar y publicado después | `mapper.ts:245`; `service.ts:939-957`, `964`, `774`, `843` | Medio | Resolver el nombre en `postHistory` al publicar, con `chatNameOf` |
| 16 | `pushName` de mensaje no es fuente de nombre de contacto ni de chat | `socket.ts:272-274`; `mapper.ts:356` | Medio | Usar `message.pushName` como `push_name` en `captureSync` y en realtime (`captureContacts`) |
| 17 | Cuatro reglas de "nombre real" distintas | `contact-names.ts:26-33`; `nombre-whatsapp.ts:16-25`; `identity.ts:66-72` | Bajo-medio | Una función compartida (contratos o núcleo) para gateway, base web y núcleo |
| 18 | Sin cuota ni lotes para reenvíos; respuesta tardía descartada | `service.ts:873-898`, `900-905`; `config.ts:140` | Medio | Cola de reenvíos con cuota (p. ej. N por minuto) en carril propio. Registrar respuesta tardía y reabrir por clave |
| 19 | Reparaciones de datos con scripts fuera del flujo | `apps/gateway-baileys/scripts/encolar-backfill.ts`, `encolar-backfill-propio.ts`, `reencolar-medios.ts` | Alto (principio "sin parches") | Integrar en la pasada (`reconcile`, filas 5 y 8) y retirar scripts |
| 20 | Códigos de motivo no coinciden con la estrategia | `service.ts:812`, `778-780`, `786-788`; `mapper.ts:159`, `329` | Medio | Enum único de motivos (`telefono_no_responde`, `telefono_sin_medio`, `error_descarga`, `sin_url`, …) |
| 21 | Medios cerrados en el mapper no suman `media_unavailable`; dead tampoco | `mapper.ts:158-160`, `329`; `service.ts:1029-1036` | Bajo-medio | Un único punto de cierre que siempre incremente el contador |
| 22 | `ptvMessage` (nota de vídeo) no entra en `mediaSpec` | `mapper.ts:139-146`, `368` | Medio (según frecuencia; verificar con mensaje real) | Añadir `ptvMessage` como `video` |
| 23 | Estados `status@broadcast` se omiten sin contador | `service.ts:349`, `355` | Bajo | Contador `estados_omitidos` por pasada |
| 24 | Estados de chat y de cola no coinciden con la estrategia | `store.ts:93` | Bajo | Renombrar o ampliar según la máquina de estados de F1 |
| 25 | Criterio de fin: la estrategia usa "menos que el límite"; el código usa "sin avance" | `service.ts:610` | Bajo (una petición extra por chat) | Añadir la condición "menos que `blockSize`" |
| 26 | Upsert de contacto sobrescribe `display_name` con `""` si llega sin nombre | `packages/db/src/repositories.ts:725` | Bajo | Excluir `displayName` del `set` cuando el valor nuevo esté vacío |

---

## Qué está bien (para no rehacerlo)

- Un medio tiene una única clave natural en la cola, y el realtime y el historial comparten camino (`store.ts:174-183`, `service.ts:453-469`).
- El reenvío se empareja por `key.id`. Un error de descarga sin código HTTP se trata como red y se reintenta (`service.ts:797-799`).
- Los nombres provisionales no se guardan en el gateway (`store.ts:529`) ni se muestran en la web (`contacto-nombre.ts:7-9`).
- La reconciliación no borra mensajes; solo reencola (`reconcile.ts:212`, `store.ts:472-500`).
- Los estados (`status@broadcast`) no crean chats ni elementos de cola (`service.ts:349`, `355`).
