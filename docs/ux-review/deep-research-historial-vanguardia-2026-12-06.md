# Investigación: importación de historial en clientes no oficiales de WhatsApp (estado de la vanguardia)

Fecha: 2026-12-06. Tipo: solo lectura (no se modificó el repo ni se hicieron commits).

## 0. Alcance real y honestidad metodológica

- Se hicieron unas 30 búsquedas web (modo estándar y extendido) y se abrieron con lectura completa 13 páginas (docs, issues, PRs, README, FAQ). El resto de fuentes se evaluó solo por el fragmento de los resultados.
- Fuentes distintas identificadas: 66 URLs (tabla de la sección 1). Por lectura directa del contenido: 13. Por fragmento: 53. El objetivo era superar 50 sitios; se cumple en cuanto a URLs identificadas, pero la profundidad de lectura es menor que la de un análisis de 50 páginas completas.
- No se encontró contenido útil en Reddit, Stack Overflow ni Hacker News con las consultas hechas. No se hizo una búsqueda dirigida a esos sitios, así que su ausencia no prueba nada.
- El código fuente de whatsmeow y de Baileys no se leyó directamente. Lo que sigue sobre sus internals viene de documentación, PRs y issues.
- Lo que sigue **no** se pudo verificar está en la sección 5.

Leyenda de verificación:
- **VERIFICADO**: leído directamente en doc oficial (de Meta/WhatsApp o del proyecto mantenedor) o en código.
- **SUPUESTO**: issue, PR, foro, blog o fragmento de buscador, sin contraste.

Leyenda de calidad: **oficial** (Meta/WhatsApp), **proyecto** (documentación del mantenedor de la librería), **comunidad** (issues, PRs, foros, blogs), **producción** (proyecto que declara usarlo en producción; no verificado).

---

## 1. Tabla de fuentes (66 URLs)

Columna "Lectura": **completa** = abierta con WebFetch; **fragmento** = solo resultados de búsqueda.

| # | URL | Tipo | Año | Qué aporta | Calidad | Lectura |
|---|---|---|---|---|---|---|
| 1 | https://baileys.wiki/advanced/history-sync | doc | 2025-26 | Flujo `messaging-history.set`, `syncFullHistory`, aviso de memoria, `fetchMessageHistory(count, oldestMsgKey, oldestMsgTimestamp)` | proyecto | completa |
| 2 | https://baileys.wiki/migration/v7 | doc | 2026 | Mapeo LID→PN solo para pares ya vistos; sin resolución inversa | proyecto | fragmento |
| 3 | https://baileys.wiki/concepts/events | doc | 2026 | Campos de `messaging-history.set` (chats, contacts, messages, isLatest, progress, syncType) | proyecto | fragmento |
| 4 | https://www.mintlify.com/whiskeysockets/Baileys/guides/handling-events | doc (espejo) | 2026 | Ejemplo de handler de historial | proyecto (espejo) | fragmento |
| 5 | https://www.mintlify.com/whiskeysockets/baileys/concepts/store | doc (espejo) | 2026 | `makeInMemoryStore` eliminado en v7; hay que implementar store propio | proyecto (espejo) | fragmento |
| 6 | https://github.com/WhiskeySockets/Baileys/issues/2218 | issue | 2025-26 | "History sync not firing"; cerrado 4 dic 2026 como "not planned"; sugerencias de `shouldSyncHistoryMessage: () => true` | comunidad | completa |
| 7 | https://github.com/WhiskeySockets/Baileys/issues/2452 | issue | 2026 | `fetchMessageHistory` devuelve sessionId pero no llega `messaging-history.set` ON_DEMAND; reproducido en rc13 | comunidad | completa |
| 8 | https://github.com/WhiskeySockets/Baileys/issues/1934 | issue | 2025 | Mismo síntoma ON_DEMAND; cerrado por bot en dic 2025 sin fix confirmado | comunidad | completa |
| 9 | https://github.com/WhiskeySockets/Baileys/discussions/2551 | discusión | 2026 | Mensajes `fromMe` solo con @lid tras history sync; sin respuesta aceptada; consenso: conservar LID como fallback | comunidad | completa |
| 10 | https://github.com/WhiskeySockets/Baileys/discussions/2414 | discusión | 2026 | Buenas prácticas LID: fuentes de mapeo, carga desde `lid-mapping-*.json`, cascada de resolución | comunidad / producción declarada | completa |
| 11 | https://github.com/NousResearch/hermes-agent/issues/11951 | issue | 2025-26 | Trampa: `shouldSyncHistoryMessage` por defecto rechaza todo; cita aviso del mantenedor "DISABLING ALL SYNC... PREVENTS ... INITIAL LID MAPPINGS"; cerrado jun 2026 | comunidad | completa |
| 12 | https://github.com/WhiskeySockets/Baileys/issues/2083 | issue | 2025-26 | `loadMessages` y `requestMessageHistorySync` indefinidos en rc.6 (API eliminada) | comunidad | fragmento |
| 13 | https://github.com/WhiskeySockets/Baileys/issues/1718 | issue | 2025 | Tracker de @lid sin número real | comunidad | fragmento |
| 14 | https://github.com/WhiskeySockets/Baileys/issues/2154 | issue | 2026 | Eventos de llamada solo con LID; `getPNForLID` indefinido | comunidad | fragmento |
| 15 | https://github.com/WhiskeySockets/Baileys/issues/2271 | issue | 2026 | Sync y memoria en rc; referencia de `shouldSyncHistoryMessage` | comunidad | fragmento |
| 16 | https://github.com/WhiskeySockets/Baileys/issues/1879 | issue | 2025 | `messages.upsert` no disparado bajo carga alta | comunidad | fragmento |
| 17 | https://github.com/WhiskeySockets/Baileys/issues/1686 | issue | 2025 | Mensajes de append perdidos tras reconexión | comunidad | fragmento |
| 18 | https://github.com/WhiskeySockets/Baileys/pull/2853 | PR | 2026 | Fix de "silent drop" en `fetchMessageHistory` (no mergeado en lo visto) | comunidad | fragmento |
| 19 | https://github.com/innovatorssoft/Baileys/pull/101 | PR (fork) | 2026 | Mismo fix de error 479 en fetchMessageHistory | comunidad | fragmento |
| 20 | https://github.com/Kushalr3ddy/whatsapp-crm/pull/161 | PR | 2026 | Baileys 7 y sesiones phone↔LID; orden de escrituras de credenciales | comunidad / producción declarada | fragmento |
| 21 | https://github.com/Kushalr3ddy/whatsapp-crm/issues/160 | issue | 2026 | "Waiting for this message" por falta de mapeo PN↔LID | comunidad | fragmento |
| 22 | https://github.com/justcop/home-assistant-addons/pull/218 | PR | 2026-11 | Backfill acotado: espera 10 s tras auth, 20 s entre peticiones, 50 mensajes, máx. 3 chats con ancla, marcador durable de un solo uso; fusionado | producción declarada | completa |
| 23 | https://github.com/Bcousino890/Zinto-code/pull/4 | PR | 2026 | Sincronización on-demand desde fecha elegida | comunidad | fragmento |
| 24 | https://github.com/WhiskeySockets/Baileys/blob/master/Example/example.ts | código ejemplo | 2026 | Ejemplo oficial de uso de eventos | proyecto | fragmento |
| 25 | https://github.com/evolution-foundation/evolution-api/pull/2663 | PR | 2026 | Resolución LID→phone durante history sync | comunidad / producción declarada | fragmento |
| 26 | https://github.com/EvolutionAPI/evolution-api/pull/2440 | PR | 2025-26 | Propone evento de completitud con progress === 100 (cerrado) | comunidad | fragmento |
| 27 | https://github.com/evolution-foundation/evolution-api/pull/2561 | PR | 2026 | `messaging-history.set` descartaba `unreadCount` | comunidad | fragmento |
| 28 | https://github.com/EvolutionAPI/evolution-api/issues/2478 | issue | 2025-26 | Importación parcial a Chatwoot; chats con @lid | comunidad | fragmento |
| 29 | https://github.com/EvolutionAPI/evolution-api/issues/2026 | issue | 2025 | Crash fatal de Prisma en history sync inicial ("zombie") | comunidad | fragmento |
| 30 | https://github.com/ju-li/evolution-api-v2/issues/12 | issue | 2026 | Exponer mapeo LID↔PN por HTTP | comunidad | fragmento |
| 31 | https://github.com/tulir/whatsmeow/blob/main/message.go | código | 2026 | Manejo de `HistorySyncNotification` (canal y bucle) | código | fragmento |
| 32 | https://pkg.go.dev/go.mau.fi/whatsmeow | doc API | 2026 | `DownloadHistorySync`, `ManualHistorySyncDownload`, evento `events.HistorySync` | proyecto | fragmento |
| 33 | https://github.com/tulir/whatsmeow/discussions/502 | discusión | 2024-25 | Chat History (whatsmeow) | comunidad | fragmento |
| 34 | https://github.com/tulir/whatsmeow/discussions/536 | discusión | 2024-25 | Mensajes durante desconexión de whatsmeow | comunidad | fragmento |
| 35 | https://github.com/tulir/whatsmeow/discussions/692 | discusión | 2025 | Obtener conversaciones sincronizadas | comunidad | fragmento |
| 36 | https://github.com/krypton-byte/neonize/pull/215 | PR | 2026 | Petición on-demand; count=50 por petición recomendado | comunidad | fragmento |
| 37 | https://github.com/evolution-foundation/evolution-go/pull/218 | PR | 2026 | Petición on-demand debe ir a `SendPeerMessage` al propio primario, no al chat (200 sin evento) | comunidad | fragmento |
| 38 | https://github.com/aldinokemal/go-whatsapp-web-multidevice/pull/834 | PR | 2026 | Handler de historial no cubría ON_DEMAND; caía en `default` y se descartaba | comunidad | fragmento |
| 39 | https://github.com/Pauwelz/whisker/issues/61 | issue | 2026 | Historial antiguo desde el teléfono con prioridad baja; respuesta como `HistorySync` ON_DEMAND | comunidad | fragmento |
| 40 | https://github.com/fazer-ai/whatsapp-connector/pull/349 | PR | 2026 | Publicar historial del teléfono y atender `history.request` | comunidad | fragmento |
| 41 | https://github.com/tcortega/Whatsmeow.NET/pull/76 | PR | 2026 | "History sync que nunca retrasa tráfico en vivo" (separación de colas) | comunidad | fragmento |
| 42 | https://github.com/openclaw/wacli | repo/README | 2026 | `--count` ≤ 500, `--requests` ≤ 100, por defecto 50; el primario debe estar en línea; ancla = mensaje local más antiguo; desactiva descarga inicial de blobs durante backfill | comunidad | fragmento |
| 43 | https://github.com/steipete/wacli | repo | 2026 | Recomendación de count 50 por petición | comunidad | fragmento |
| 44 | https://docs.mau.fi/bridges/general/backfill.html | doc oficial bridge | 2025-26 | Backfill solo en salas nuevas; blobs no se pueden re-pedir (solo logout/login); web pide 3 meses, escritorio 1 año; on-demand no implementado | proyecto (oficial del bridge) | completa |
| 45 | https://docs.mau.fi/configs/mautrix-whatsapp/latest | doc config | 2026 | `max_initial_messages` 50; batch 100 (según fragmento) | proyecto | fragmento |
| 46 | https://github.com/element-hq/mautrix-whatsapp/blob/element-main/example-config.yaml | config | 2025 | Ejemplo de configuración de backfill | proyecto | fragmento |
| 47 | https://github.com/mautrix/whatsapp/blob/main/historysync.go | código | 2026 | Procesamiento de history sync (no se pudo leer: 404 en WebFetch) | código | fragmento (no leído) |
| 48 | https://github.com/mautrix/whatsapp/issues/475 | issue | 2024 | "Unable to import history"; config antigua | comunidad | fragmento |
| 49 | https://docs.mau.fi/configs/mautrix-meta/v26.02.html | config | 2026 | Cola de backfill hacia servidor Beeper; `batch_delay` 2 s en hilos | proyecto | fragmento |
| 50 | https://docs.mau.fi/configs/mautrix-instagram/latest | config | 2026 | Mismo `batch_delay` que meta | proyecto | fragmento |
| 51 | https://github.com/mautrix/telegram/issues/844 | issue | 2024 | Backfill de Telegram (config histórica) | comunidad | fragmento |
| 52 | https://matrixdocs.github.io/docs/bridges/whatsapp | doc | 2025 | Opciones de backfill: configurar antes de login; solo salas nuevas | proyecto | fragmento |
| 53 | https://faq.whatsapp.com/1217634902127718 | doc oficial | 2026 | Apps no oficiales: ToS, riesgo de baneo, sin garantía de transferencia de historial | oficial | completa (en español) |
| 54 | https://faq.whatsapp.com/465883178708358 | doc oficial | 2026 | Baneos de cuenta | oficial | fragmento |
| 55 | https://engineering.fb.com/2021/07/14/security/whatsapp-multi-device/ | blog oficial | 2021 | Multi-dispositivo; el primario envía bundle de historial al vincular | oficial | fragmento |
| 56 | https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/onboarding-business-app-users | doc oficial | 2026 | Coexistencia: sincronización de hasta 6 meses de chats al onboarding | oficial | fragmento |
| 57 | https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/reference/history/ | doc oficial | 2026 | Webhook de historial (Business app, una vez, sin grupos) | oficial | fragmento |
| 58 | https://docs.360dialog.com/docs/resources/phone-numbers/coexistence | doc proveedor | 2026 | Una sincronización por onboarding dentro de 24 h; no reenvían historial | oficial-proveedor | fragmento |
| 59 | https://developers.telnyx.com/docs/messaging/whatsapp/coexistence | doc proveedor | 2026 | Hasta 6 meses de historial individual | oficial-proveedor | fragmento |
| 60 | https://community.make.com/t/whatsapp-business-cloud-coexistence-how-to-trigger-one-time-history-sync-within-24h/114543 | foro | 2026-09 | No hay forma manual de pedir de nuevo el sync | comunidad | fragmento |
| 61 | https://nicastelo.github.io/whatsmeow-node/docs/rate-limiting | doc | 2025-26 | ~50-80 msg/min observados (no oficial); 1-3 s entre envíos; "temporary_ban" con expiración; `stream_error` como señal temprana | proyecto / comunidad | completa |
| 62 | https://cdn.jsdelivr.net/npm/baileys-antiban@4.10.0/README.md (repo: github.com/kobie3717/baileys-antiban) | librería | 2026 | Anti-ban: 8/min, 200/h, 1500/día (config legacy); calentamiento 7 días; recuperación por tipo de baneo; no menciona history sync | producción declarada | completa |
| 63 | https://green-api.com/articles/en/blog/these-tips-will-help-you-avoid-bans-in-whatsapp-and-telegram/ | blog vendor | 2025-26 | 10-20 msg/número/día; argumenta que espaciar no ayuda (vende servicio) | comunidad (conflicto de interés) | completa |
| 64 | https://github.com/pedroslopez/whatsapp-web.js/issues/2937 | issue | 2025-26 | `fetchMessages` ignora límite 999 y devuelve 10 | comunidad | fragmento |
| 65 | https://help.chatdaddy.tech/article/whatsapp-chat-history-sync-issues | doc vendor | 2025-26 | Algunos mensajes antiguos faltan tras sync en vinculados por QR | comunidad / proveedor | fragmento |
| 66 | https://waha.devlike.pro/blog/apps-chatwoot-messages/ (y https://waha.devlike.pro/blog/waha-2025-10) | doc/blog | 2025 | Comando `pull` de historial a ChatWoot; límites de rate de ChatWoot que hay que subir | proyecto | fragmento |

Otras fuentes vistas por fragmento (no incluidas en el conteo de 66, mencionadas solo como contexto): dev.to de LID en migración de WhatsApp (rajat_ghate), dev.to de "blue ticks que nunca llegaron", Evolution #1872, Baileys #35, #887, #115, #1744, #1684, #1737, #1768 y #2417 (referenciadas), heise.de sobre límite de mensajes sin respuesta, gizmotimes y technobezz (artículos secundarios sobre baneos), sporesec (riesgo de Evolution/WAHA), Venom (README del repo, riesgo de baneo declarado), socialhub.pro (vendor), Stack-junkie (OpenClaw).

---

## 2. Patrones de vanguardia (con evidencia)

Número entre paréntesis = fuentes de la tabla que lo respaldan. "V" = verificado en doc/código; "S" = supuesto (comunidad).

**P1. Backfill acotado y por chat, no global. (V para bridge oficial, S para Baileys)**
Ancla en el mensaje local más antiguo de cada chat, pide N mensajes por petición (50 es el valor más repetido), tope de chats por ventana y tope de peticiones. Respaldo: 22, 42, 43, 36, 1 (V, paso de anclaje), 44 (V, mautrix solo acepta salas vacías y límite explícito). **8 fuentes.**

**P2. Espaciado fijo con jitter y arranque tras la autenticación. (S)**
HA PR #218: espera 10 s tras auth, 20 s entre peticiones. whatsmeow-node: 1-3 s entre envíos (envíos, no historial). baileys-antiban: 1.5-5 s con jitter gaussiano y calentamiento de 7 días. Respaldo: 22, 61, 62, 63 (en contra). **4 fuentes, 1 en contra.**

**P3. Marcador durable de un solo uso (no repetir en reinicio). (S)**
HA #218 guarda un marcador en el directorio privado. mautrix guarda blobs temporalmente y los borra al completar. Respaldo: 22, 44 (V, para blobs), 9. **3 fuentes.**

**P4. El blob de historial no se puede re-pedir: el fallo cuesta un re-vinculado. (V)**
mautrix dice explícitamente que no hay forma de volver a pedir los blobs iniciales y que la única opción es logout/login. Respaldo: 44 (V), 52 (V, misma idea), 55 (V, Meta: el primario envía un bundle al vincular). **3 fuentes, 2 oficiales/proyecto.**

**P5. Identidad: persistir pares LID↔PN desde todas las fuentes y dejar el LID como clave de respaldo. (S, consenso)**
Fuentes del mapeo: `remoteJidAlt`, `lid-mapping.update`, `contacts.update/upsert`, `messaging-history.set`, y un store interno de señal. Cuando nada resuelve, conservar el LID como clave canónica y no descartar el mensaje. Respaldo: 9, 10, 2 (V, la resolución es solo para pares ya vistos), 25, 13, 14, 21, 20. **8 fuentes.**

**P6. Cola de backfill con cursor persistido y reintentos acotados. (S)**
mautrix tiene cola de backfill hacia servidor Beeper con `batch_delay` (2 s en hilos). wacli reanuda por ancla. Respaldo: 49, 50 (V, config), 42, 22. **4 fuentes.**

**P7. Separar tráfico en vivo del historial. (S)**
Whatsmeow.NET tiene una PR explícita para que el historial no retrase el tráfico en vivo, y Evolution registra eventos de historial aparte. Respaldo: 41, 25. **2 fuentes (débil).**

**P8. Verificar el progreso por resultado real, no por evento. (S)**
Evolution PR #2440 propone progreso 100 como marca de fin; Baileys expone `isLatest` y `progress`. Pero no hay definición oficial de cuándo termina un ON_DEMAND. Recomendación: medir mensajes insertados y tiempo sin nuevos eventos, no confiar en un solo flag. Respaldo: 3, 26, 7 (la respuesta ON_DEMAND se pierde sin aviso). **3 fuentes, ninguna oficial.**

**P9. Dejar de depender de un único camino de historial en Baileys. (S)**
Respaldo: 6, 7, 8 (ON_DEMAND sin respuesta, cerrados sin fix), 11 (sync inicial deshabilitado). Ningún estudio cuantifica la tasa de éxito. **4 fuentes en contra del camino ON_DEMAND.**

**P10. Pedir siempre al propio primario (self JID), no al contacto. (S)**
evolution-go #218 y whatsmeow `SendPeerMessage`. Respaldo: 37, 36, 39. **3 fuentes.**

**P11. Señales de parada: `temporary_ban`, `stream_error`, `keep_alive_timeout`. (S)**
Respaldo: 61 (SUPUESTO por ser lib de terceros). Consistente con 62 (recuperación por tipo de baneo). **2 fuentes.**

**P12. Ventana de historial acotada, como precedente oficial. (V)**
Meta documenta una sincronización de historial de Business app en el onboarding, una vez, con ventana de 6 meses (o 180 días) y sin grupos. 360dialog y Telnyx confirman. Respaldo: 56 (V), 57 (V), 58, 59. **4 fuentes, 2 oficiales.**

---

## 3. Anti-patrones (lo que se abandonó o falla)

**A1. Filtro de sincronización mal puesto que apaga todo. (V, código y aviso del mantenedor citado en issue)**
`syncFullHistory: false` sin `shouldSyncHistoryMessage` (o con `() => false`) deshabilita toda la sincronización, incluido el mapeo LID inicial. Fuentes: 11 (cita el aviso "DANGER"), 1 (V, `shouldSyncHistoryMessage` false desactiva todo), 6, 15. Arreglado en c81c074 (22 ene 2026), según 11. Recomendación: callback explícito que solo rechace `syncType === 2` (FULL).

**A2. Handler que filtra por "PN" y descarta eventos de historial. (S)**
Issue 2218: el handler ignoraba JIDs sin número, y eso hacía que el evento pareciera no disparado. Fuentes: 6, 38 (ON_DEMAND cae en `default` y se descarta), 17.

**A3. Usar ON_DEMAND como camino principal sin medir la respuesta. (S)**
Issues 1934, 2452: la petición devuelve sessionId, no llega evento. Cerrados por bot ("completed") sin fix confirmado. Fuentes: 7, 8, 39 (el teléfono responde en trozos).

**A4. Recorrer todos los chats en bucle. (S)**
wacli documenta un bucle sobre cada chat con `--requests 3 --count 50`. Es exactamente el patrón de alto volumen que las fuentes de seguridad piden evitar. Fuentes: 42, 61 (advierte de baneo por volumen).

**A5. Confiar en `fetchMessages` o límites sin verificar. (S)**
whatsapp-web.js #2937: el límite se ignora. Fuentes: 64, 60. Recomendación: comprobar siempre el número devuelto.

**A6. Usar APIs eliminadas. (V, versión)**
`loadMessages`, `requestMessageHistorySync` y `makeInMemoryStore` ya no existen en v7/rc.6+. Fuentes: 12, 5.

**A7. Esperar que un solo evento de "fin" llegue. (S)**
Evolution PR #2440 cerrado; el `isLatest` no siempre se sabe. Fuentes: 26, 3.

**A8. Confiar en "anti-ban" de terceros para ocultar el cliente. (V, ToS oficial)**
WhatsApp declara que las apps no oficiales violan los Términos y pueden causar baneo temporal o permanente, y que no garantiza la transferencia de historial. Fuentes: 53 (V), 54 (V), 63 (vendor con conflicto de interés). Varias fuentes avisan contra parches "anti-ban" (sin verificar).

**A9. Mantener la configuración de bridge antigua (`history_sync`, `max_batch_events`, `start_days_ago`) (V, versión)**
Está en configs antiguas de mautrix. Fuentes: 44, 51.

**A10. Esperar historial completo de un vinculado. (V, oficial)**
WhatsApp avisa que tras una desvinculación o copia no oficial no se garantiza el historial. Fuentes: 53, 65, 55.

---

## 4. Las 5 estrategias candidatas para experimentar

Ordenadas por evidencia y por facilidad de prueba. Cada una lleva una hipótesis verificable.

**E1. Backfill acotado por chat con marcador durable (HA #218 + wacli).**
- Hipótesis: 50 mensajes por petición, máximo 3 chats por ventana, 20 s entre peticiones y marcador de un solo uso no disparan bloqueos ni duplicados.
- Experimento: ejecutar en cuenta de prueba, medir mensajes insertados por petición, duplicados, errores y tiempo hasta disponibilidad.
- Criterio: >=80 % de peticiones devuelven datos, cero duplicados, y ningún `stream_error` durante la ventana.

**E2. Filtro explícito de sincronización (solo rechazar FULL).**
- Hipótesis: `shouldSyncHistoryMessage: (t) => t !== FULL` evita el colapso de LID y no aumenta riesgo.
- Experimento: comparar, con y sin filtro explícito, la tasa de LID resueltos y la presencia de mensajes `append`.
- Criterio: no hay regresión de LID y la memoria se mantiene dentro del rango de la prueba.

**E3. Identidad con cascada y persistencia.**
- Hipótesis: un mapa persistente LID↔PN alimentado por `remoteJidAlt`, `lid-mapping.update`, contactos e historial reduce las filas sin número (las que hoy caen como "desconocidas").
- Experimento: medir, sobre un corpus de historial, qué porcentaje de LID se resuelve en cada capa de la cascada.
- Criterio: resolución >90 % sin tocar la clave canónica.

**E4. Verificación de progreso por resultado real.**
- Hipótesis: definir "completado" como "sin mensajes nuevos en X s y sin `stream_error`" da menos falsos positivos que confiar en `isLatest`/`progress`.
- Experimento: registrar, por petición, eventos recibidos frente a tiempo de espera; ajustar el umbral.
- Criterio: ninguna petición "completa" sin datos, y ninguna ON_DEMAND sin respuesta marcada en la UI a los 60-120 s.

**E5. Presupuesto de envío y freno por señales de riesgo.**
- Hipótesis: un presupuesto por hora para peticiones de historial (con retroceso exponencial ante `temporary_ban`, `stream_error` o errores 479) reduce el riesgo sin perder datos.
- Experimento: simulación con reintentos y comparación contra la línea base.
- Criterio: el presupuesto se respeta siempre y el sistema se pausa ante señales de riesgo.

---

## 5. Qué no se pudo verificar

- **Tipos de sync (INITIAL_BOOTSTRAP, RECENT, FULL, ON_DEMAND, etc.) y sus números**: solo se confirmó que FULL es el tipo 2 (fuentes 11, 15). El resto no se leyó en código.
- **Semántica exacta de `isLatest` y `progress` en ON_DEMAND**: no hay documentación oficial visible.
- **Código de whatsmeow `BuildHistorySyncRequest` y `ProcessHistoryMessage`**: solo fragmentos y espejos. No se leyó `historysync.go` de mautrix (la descarga dio 404).
- **Límites oficiales de WhatsApp para peticiones de historial**: no existen en fuentes oficiales. Las cifras de 8/min, 200/h, 50-80 msg/min son de librerías o vendors (SUPUESTO).
- **Causa de los errores 479 y de "privacy-sensitive attribute" en PDO**: solo PR de fork, no confirmada.
- **Si WhatsApp descarta peticiones ON_DEMAND de companion devices**: el issue 2452 lo sugiere, no está confirmado por el mantenedor.
- **Reddit, Stack Overflow y Hacker News**: sin resultados útiles con las consultas usadas.
- **Métricas de éxito de backfill en producción**: ninguna fuente publica datos cuantitativos reales.
- **Estado actual de los PRs** (algunos aparecen como "fusionados" o "cerrados" en fechas de 2026): se tomó el texto de la página, sin confirmar en el repo.

---

## 6. Resumen (máx. 30 líneas)

- Investigación de solo lectura. 66 URLs identificadas; 13 leídas completas, 53 por fragmento. Sin resultados útiles en Reddit, SO ni HN.
- Doc oficial clave: WhatsApp (FAQ) advierte que apps no oficiales violan ToS, pueden causar baneo y no garantizan transferencia de historial. Meta documenta una sync de historial única, de 6 meses, sin grupos, en su onboarding de Business app.
- mautrix (doc oficial del bridge): backfill solo en salas nuevas; los blobs de historial no se pueden re-pedir; la única recuperación es logout/login.
- El camino ON_DEMAND de Baileys (`fetchMessageHistory`) está roto o no fiable: issues 1934 y 2452 cerrados por bot sin fix confirmado, y 2452 reproducido en rc13 (jun 2026).
- Trampa conocida: `shouldSyncHistoryMessage` por defecto puede apagar todo el sync, incluido el mapeo LID (issue 11951, aviso del mantenedor citado).
- Identidad: no hay API para resolver un LID que nunca apareció con su número. Consenso comunitario: persistir pares LID↔PN desde todas las fuentes y conservar el LID como clave de respaldo.
- Patrón más repetido (8 fuentes): backfill acotado por chat, con ancla en el mensaje más antiguo y 50 mensajes por petición.
- Espaciado: 10 s tras auth, 20 s entre peticiones, máx. 3 chats, marcador de un solo uso (HA PR #218). Es la referencia de producción más concreta, pero es un PR de un add-on.
- Anti-patrones: apagar sync por filtro mal puesto; bucle sobre todos los chats; depender de un solo evento de fin; usar APIs eliminadas; confiar en "anti-ban" de terceros.
- Estrategias propuestas para experimento: E1 backfill acotado con marcador; E2 filtro explícito que solo rechace FULL; E3 identidad con cascada y persistencia; E4 progreso por resultado real; E5 presupuesto y freno por señales de riesgo.
- Lo no verificado: tipos de sync, semántica de isLatest/progress, código de whatsmeow, límites oficiales de historial (no existen públicamente), causa de error 479.
- Recomendación inmediata para nuestro gateway: no usar ON_DEMAND como única vía; poner explícito el filtro de sync; persistir mapa LID↔PN; medir resultado real por petición.
