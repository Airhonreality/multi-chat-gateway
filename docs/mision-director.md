# Misión del director — estado vivo

Plan de referencia: `docs/plan-cierre-2026-12-17.md`. Se actualiza en cada ciclo.

## Estado de pasos

| Paso | Descripción | Estado | Resultado |
|---|---|---|---|
| 1 | Postgres Docker y pruebas de db (D1) | Hecho (con reservas) | Commit `c6977ca`. Postgres 16 en puerto 5433. Corrida limpia: 375 pruebas, 365 pasan, 0 fallan, 10 omitidas (sin `DATABASE_URL_TEST`). Fallo intermitente de `agents-repo.pg.test.ts` bajo carga (OOM a las 07:45), no reproducido en aislado. Sub agente lanzado para cerrar omitidas y causa raíz |
| 2 | Motor de transcripción reproducible (D3, D2) | Hecho (motor) | Commit `0cf6fc3` en `integracion/sincronizacion-agentes`. Nota real transcrita OK con CLI. Pendiente: trabajador de la app y estado `transcrita` en base |
| 3 | Web de sincronización (D5) | En curso | Sub agente lanzado; sin informe |
| 4 | Lockfile (D4) | Pendiente | |
| 5 | Verificación completa | Pendiente | |
| 6 | Merge a master (D6) | Pendiente | |
| 7 | Limpieza de worktrees (D7) | Pendiente | |
| 8 | Informe final | Pendiente | |

## Pendiente conocido

- El trabajador automático no está conectado en `apps/` ni en `packages/db`; la app todavía no usa `scripts/transcription/.venv`.
- No hay verificación del estado `transcrita` en la base.

## Reglas vigentes

- Sin push. Commits locales en español con `Co-Authored-By: Claude Haiku 5.5 <noreply@anthropic.com>`.
- No tocar el árbol principal con trabajo ajeno sin commitear.
- Merge a `master` solo con todos los criterios de D6 en verde.

## Anexo urgente: medios del historial no llegan (prioridad 1)

- Ver `docs/plan-cierre-2026-12-17.md`, sección "Anexo urgente". ~150 notas de voz en base sin audio local.
- Estado: paso a (diagnóstico de solo lectura) en curso. Fallo sin clasificar: (a) no se encola, (b) descarga falla, (c) subida falla, (d) subida OK pero no guardado.
- Bloquea la transcripción y la respuesta de la IA. El paso 2 (trabajador) se evalúa después de esto.
- Diagnóstico A (solo lectura, copia fría en `.backups/pglite-data-frio-20261217-075610`, 96 MB):
  - Base viva: PGlite en `.pglite-data` (el launcher fuerza `DB_DRIVER=pglite`). Postgres 5432 no lo usa la app.
  - Mensajes totales 28.119. Mensajes de medio 121 (imagen 68, audio 38 de ellos 35 notas de voz, documento 10, video 5).
  - Con objectKey: 121 de 121. Claves distintas: 114. Las 114 existen en `apps/web/data/media/media/<org>/<sha256>`. Faltantes: 0. En disco sin referencia: 7.
  - Origen de medios: 0 de 121 son `history`; los 121 son `realtime`. Hay 24.436 mensajes `history` sin medios registrados.
  - `media_objects`: 121 filas, todas `status='uploading'`, ninguna `stored` ni `missing`, aunque los archivos están en disco.
  - Conclusión provisional: la premisa "~150 notas sin audio" no se confirma en la copia. Lo que sí falla: los medios del historial no se registran como mensajes de medio (posible caso a) y el estado de subida nunca se actualiza (caso d). Pendiente de confirmar con el diagnóstico B.
  - Aviso: el gateway falla con `fetch failed` al postear a `/api/gateway/events`; la app del launcher (puerto 50298) no está corriendo.
  - `.backups/` aparece sin ignorar en git; hay que decidir si va a `.gitignore`.
- Diagnóstico B (cola y log):
  - Cola de medios (sqlite gateway-baileys): 128 `done`, 0 pendientes, 0 muertos. Los 128 corresponden a mensajes `realtime` ya guardados. Ningún mensaje de historial tiene tipo `media`.
  - Log: 1.604 `history.upload_failed` (red y `media/plan` con `fetch failed`) entre 14 y 16 dic. Error global más frecuente: `POST /api/gateway/events -> 503` (76.980 líneas).
  - Código de referencia: `apps/gateway-baileys/src/history/service.ts:650` (mediaStep), `media.ts:93` (uploadMedia), `socket.ts:358` (downloadMedia).
  - Provisional: los fallos de red (infra) son reintentables; (a) y (d) sin evidencia directa. Falta cruzar los 1.604 fallos con mensajes y con `media_objects` (en curso).
- Cruce de fallos (adfb2a69): los 107 ids de cola fallidos (kind media, origin realtime) están todos `done` y con objectKey. Los fallos de red se reintentan (`service.ts:815-824`), no se pierden. Causa confirmada de `uploading`: modo local no llama `completeMedia` (`media.ts:103-109`, vs `media.ts:132` en modo direct); `fs-storage.ts:101` es no-op. Los 121 objetos están en disco.
- Lectura: el audio sí está guardado en el disco para los medios realtime. La pregunta abierta es por qué el historial no importa medios (0 mensajes de medio con origin history).
- Asignado a sub director C3: corregir la causa de `uploading` con prueba y verificar el backfill de historial. Trabajo en /tmp/integracion-wt.

## Backlog de puntos abiertos

Ver `docs/backlog-director.md`. Carriles C1 a C4 delegados a sub directores. Reglas: no borrar datos del usuario ni enviar a terceros sin consulta.

## C3 cerrado (medios): causa corregida, reparación pendiente

- Commit `94d2b1c` en `integracion/sincronizacion-agentes`: el modo local de `uploadMedia` ahora llama a `completeMedia`, igual que el modo direct. Pruebas nuevas: antes 2 de 10 fallan, después 10 de 10 pasan. Suite de gateway-baileys: 148/148. Sin push.
- Pendiente: los 121 registros `uploading` no se han reparado. Hay que re-planificar cada medio en una copia de la base antes de tocar la base viva.
- Pendiente: la causa de los 0 mensajes de medio con origen `history` sigue abierta. El código sí encola y mapea medios de historial; falta comprobarlo con datos reales.
- Aviso: `/tmp` (tmpfs) al 100 %. Los mayores son `/tmp/integracion-wt` (2,9 GB), `vs_perf` (1,1 GB), `pytest-of-airhon` (640 MB) y `c1-2026-12-17` (635 MB). No borrado.

## Regla de disco (2026-12-17)

- `/tmp` es tmpfs (RAM, 7,5 GB). No usarlo para trabajo nuevo.
- Temporales de agentes: `TMPDIR=/home/airhon/.cache/mcg-tmp`.
- Copias de bases y respaldos: `/home/airhon/.cache/mcg-backups/` (disco) o `.backups/` del repo.
- El worktree `/tmp/integracion-wt` se mueve a disco solo cuando no haya agentes escribiendo en él.
- Higiene: primero mover lo que deba conservarse, luego borrar solo lo desechable y verificado.

## Higiene de /tmp (2026-12-17, 08:16)

- `/tmp`: 4,0 GB usados antes, 3,3 GB después (44 %). Liberado ~0,7 GB.
- Movido a `/home/airhon/.cache/mcg-backups/`: pgl-bak, pgl-copia, pg-ensayo, pg-analisis, sub-medios-copia, c1-2026-12-17, libctranslate2.bak.so.
- Borrado: node-compile-cache (caché regenerable).
- Pendiente: integracion-wt (2,9 GB) sigue en RAM. Procesos activos: 1087916 (run-db-matrix) y 1087982. Se mueve cuando terminen.
- Pendiente: c4-item5-revision, c4-item9-anonimizadas y c2-envios siguen en /tmp porque sus ítems están abiertos.
- Pendiente: 732 directorios `tmp??????` de Python, ~1,3 MB cada uno, sin verificar propiedad.

## Cierre de higiene (último paso, al terminar todo)

Ver `docs/plan-cierre-2026-12-17.md`, paso 9. Resultado esperado: en el equipo queda solo lo de la aplicación dentro de su ecosistema. Nada de `/tmp` ni cachés residuales fuera del proyecto. Los datos del usuario no se tocan.

## C1 cerrado (datos y conversaciones)

- Sin pérdida de conversaciones en la ventana 14-dic 21:10 a 15-dic 07:31. Faltan 3 mensajes salientes en la restaurada, ya presentes en la viva.
- La base dañada `.pglite-data-danado-20261215` no abre. Su contenido queda sin verificar. Recuperarla requiere una herramienta compatible con el build de PGlite. Propuesta pendiente, no ejecutada.
- Los "7 conversaciones" son el Postgres Docker, no la app. Los 183 mensajes "faltantes" están en conversaciones sin `chat_jid`; no hay pérdida.
- Hallazgo: `conversations.history_state` vale `pending` en las 826 filas. Hay que corregirlo.
- Copias de trabajo: `/home/airhon/c1-2026-12-17-copias/`. Se mueven a `.backups/` en el cierre.

## Paso 2 cerrado (transcripción), con reservas

- Commit `7e74569` en `integracion/sincronizacion-agentes`. Función `createLocalWhisperxTranscriber` en `packages/core/src/transcription/compose.ts`.
- Verificación real en Postgres de integración (localhost:5433, base `agency`, vacía al inicio): una nota de voz de prueba apuntando a la nota real pasa a `transcrita`, con el texto esperado, modelo `whisperx:small`, 1 intento.
- Dos bugs corregidos en `packages/db/src/voice-note-queue.ts`: fecha pasada como parámetro (postgres.js) y JSON doblemente codificado. Solo visibles con Postgres real.
- Pruebas de core: 732/732 en verde. Tipos de core sin errores.
- Pendiente: conectar el worker en el arranque de la app (no tocado). La base de integración tiene datos de prueba (`client_ref` `vn-verify-*`).

## C4 cerrado (calidad y pruebas), con pendientes

- Ítem 4: 2 estados identificados, lista sin subir al repo; borrar requiere consulta.
- Ítem 5: script de unión revisado, NO aplicado. Recomendación: no aplicar sin confirmar el vínculo @lid-número.
- Ítem 6: pruebas de exportación 26/26; core 612/612.
- Ítem 7: commit `55a6dc6`. Simulaciones fuera de la ruta real; web 268→275 en verde.
- Ítem 8: abierto. `packages/db` sin Postgres: 354 pruebas, 241 pasan, 113 omitidas. La cifra de 133 no cuadra; hay que revisarla.
- Ítem 9: commit `6e1bd53`, 14 de 15 capturas anonimizadas. Originales en el historial de git; borrarlos requiere consulta.
- Aviso: un sub agente borró su propia copia de PGlite en `/tmp` (96 MB). Pendiente comprobar que no era ajena.

## Ítem 8 bloqueado

- Un vitest del agente de base (pid 1244345) sigue en `/tmp/integracion-wt/packages/db` y relanza la suite de forma continua. Ocupa `agency_test`.
- No lo interrumpo sin confirmar que no hace falta: es un proceso de otro agente.
- Siguiente paso: cuando termine, ejecutar `history-repo.pg.test.ts` contra `agency_test`.

## Ítem 8 cerrado (con una reserva)

- `packages/db` con Postgres: 375/375 pasan, 0 omitidas, 38/38 ficheros (`agency_test`).
- 6 repeticiones verdes (maxWorkers 1 y 3). No se reproduce el fallo de `agents-repo.pg.test.ts`.
- Reserva: 3 SIGKILL con workers por defecto, probablemente presión de memoria. Hipótesis: setup compartido en `agents-repo-contract.ts`. Blindar requiere cambio de código, no hecho.

## Reparación de 121 medios `uploading` (08:37)

- Hecha en `/home/airhon/Proyectos/multi_chat_gateway/.pglite-data` (base de la raíz). Copia previa: `~/.cache/mcg-backups/pglite-data-pre-uploading-20261217-083741/`. Resultado: 121 `stored`, 0 `uploading`.
- Hallazgo: los servidores web en ejecución (pids 324764, 324950, 919500) usan `.claude/worktrees/integracion/apps/web/.pglite-data` (41 MB, `DATA_MODE=mock`), no la base de la raíz. La reparación NO se ha verificado en esa base.
- El gateway (pid 16823) tiene cwd en la raíz del repo; no se pudo leer su entorno, así que no se sabe qué base usa.
- Pendiente: decidir qué base es la viva y repetir la reparación allí si corresponde.

## Autorización del usuario: borrado total y sincronización desde cero (2026-12-17)

- El usuario autoriza borrar toda la base de datos, el historial del gateway, la sesión de WhatsApp y los medios de la app, sin conservar copias. Tiene los chats en su celular.
- Orden: esperar a que terminen (a) el arreglo de duplicados @lid en la rama de integración y (b) la base de prueba desde el historial. Luego parar el gateway con el launcher, borrar, arrancar limpio y vincular con QR.
- El usuario escanea el QR con su teléfono. Ese paso lo hace él.
- Criterio de éxito: sincronización completa de chats, medios y transcripción, sin estados, sin conversaciones duplicadas por @lid, y sin errores en el log.

## Arranque limpio (09:20)

- Datos borrados en el árbol principal (base, historial del gateway, sesiones, medios) y carpetas `apps/gateway-baileys/.backup-*` (copias de diciembre 15) eliminadas, según la autorización.
- App en marcha desde la rama de integración: http://localhost:50298 (`/canales` responde 200).
- Gateway NO en marcha: bloqueado por la marca `gateway-parada-manual.json` (parada manual del usuario del 16 de diciembre). Desbloqueo: que el usuario pulse «Conectar WhatsApp» en /canales.
- Aviso: un `POST /registro` 200 a las 09:01:30 (hora local) en el log. El agente no lo lanzó. Confirmar qué organización se creó.

## Sesión autónoma de 5 horas (17 dic, tarde)

Objetivo: sincronización perfecta de inicio a fin, verificada con pruebas aisladas. Sin escanear QR. Sin tocar la sesión de WhatsApp viva.

Restricción: el gateway no se reinicia sin el botón «Conectar WhatsApp» (marca de parada manual). Por eso el trabajo se valida con repetición de datos reales, no con reinicios.

Criterios de salida (todos con cifras):
1. Vínculo @lid→número persistido: contact_identities y phone_e164 con datos para los contactos @lid que tienen mapeo en la sesión.
2. Duplicados: 0 contactos con dos conversaciones para la misma persona.
3. Nombres: sin "(sin nombre)" donde exista nombre en la sesión o en eventos.
4. Importación: cola de historial que avanza hasta vaciarse; chats en complete, sin pending residual.
5. Medios: media_objects en stored para los medios descargados.
6. Sin estados (status@broadcast) como conversaciones.
7. Errores de nuestro código: 0 (los de descifrado de Baileys se listan aparte).

Método: 1) datos reales de la sesión y del historial, copiados solo lectura; 2) pruebas aisladas por hipótesis; 3) corrección en código con prueba roja/verde; 4) verificación con repetición de datos reales.

## Avances de la sesión autónoma (17 dic, tarde)

- Vínculo @lid→número: causa confirmada (sesión con mapeos; historial sin usarlos por defecto). Commit `ae1f573`: el historial usa el mapeo y publica el alias. Pruebas gateway 177/177, core 637/637.
- Prueba extremo a extremo aislada (PGlite temporal): 1 contacto, 1 conversación, 3 mensajes, teléfono guardado, sin duplicados. Pendiente: orden inverso y ruta HTTP.
- Nombres: causa confirmada (búsqueda solo por @lid; nombre fijado al encolar; handles no sustituidos). Commits `877b32b`, `4adce1c`, `ddee5de`. Pruebas gateway 179/179, core 641/641.
- Pendiente: reenviar chats ya importados para aplicar nombres (lista desde base viva, solo lectura); 88 contactos sin nombre en ninguna fuente.
- Pendiente: cola de historial (378 chats y 2322 medios pendientes). Sub agente en curso.
- Pendiente: ruta web `POST /api/gateway/history/chat-state` (archivos con cambios ajenos).
- Restricción: cualquier cambio del gateway requiere reinicio con el botón «Conectar WhatsApp».

## Cierre de código de la sesión autónoma (17 dic, tarde)

Commits (todos en feat/motor-agentes-mcp, sin push):
- Vínculo @lid→número: ae1f573.
- Nombres: 877b32b, 4adce1c, ddee5de.
- Cola de historial (backfill de todos los chats, medios fuera de retención sin esperar, concurrencia de medios 6): 30c9514.

Pruebas: gateway 184/184, core 641/641 (último informe de cada sub director).

Requiere reinicio del gateway (botón «Conectar WhatsApp» del usuario): todo lo anterior actúa al reiniciar. La migración de la columna newest_ts se aplica sobre la base viva al arrancar (aditiva).

Pendiente tras el reinicio: medir duplicados, nombres, cola (ritmo real), medios stored y errores del proceso nuevo. Pendiente de código: ruta web POST /api/gateway/history/chat-state (archivos con cambios ajenos), reenvío de nombres para chats ya importados, orden inverso del vínculo, ruta HTTP real.

## Reinicio del gateway con código nuevo (17 dic, 16:5x)

- El usuario pulsó «Conectar WhatsApp» (marca de parada eliminada). El gateway anterior (pid 3963798) estaba con código viejo; se paró con SIGTERM y no volvió a arrancar solo.
- Arranque manual con las mismas variables del servicio (APP_URL, GATEWAY_DATA_DIR) desde apps/gateway-baileys. Nuevo pid 4071421, conectado (heartbeat connected:true), recibiendo lotes del historial y emitiendo history.identity_resolved (código nuevo).
- Único error: chat-state 404 (ruta pendiente, esperado).
- Medición pendiente a los ~15 min del arranque.
