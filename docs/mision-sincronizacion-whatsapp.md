# Misión: sincronización WhatsApp de punta a punta

Documento de estado del director técnico. Se actualiza al cerrar cada fase.

> **Estado del diseño:** la estrategia del 2026-12-18 (`docs/archivo/estrategia-sincronizacion-determinista.md`) está archivada. Desde el 2026-12-19 el plan de trabajo es la misión pegada por el usuario (fases F1 a F6, criterios C1 a C10, decisiones D1 a D13); este documento recoge el estado y las cifras.

## Estado al salir del director (2026-12-20, tras D93)

Plan vigente: fases F1 a F6 de la misión pegada por el usuario el 2026-12-19. La tabla "Fases" de más abajo es del 2026-12-18 y se conserva como histórico.

- Vinculación del gateway: confirmada a las 11:01:52 del 2026-12-19 (D25). Visor de QR parado.
- Captura en curso `2026-12-19-primera-conexion`: 3.417 registros y 0 fallos a las 00:05 del 2026-12-20. Sigue abierta: cerrarla es decisión del usuario.
- Salud a las 00:05: gateway con respuesta 200 y conectado; navegador con sesión iniciada; memoria disponible 6,7 GiB (el umbral para no lanzar sub-agentes es 3 GiB).
- F1 entregada: `docs/diagnostico-orden-y-lectura.md` (commit 834a775; su frase sobre el límite de scroll se corrigió por D44).
- F2 cerrada: `docs/diseno-pipeline.md` aceptado y comiteado (5da82d4; D53 a D55). La segunda revisión dio CON ERRORES; sus 17 puntos se aplicaron y se comprobaron por contenido.
- F3 unidad 1 (medios uniformes) cerrada: commit 89b4d47 (D57 a D60). Unidad 2 (nombres) en 59df86f y su corrección 2b en 7be4661 (rango y marca por nombre, DP2; D61 a D63). Pendientes en F3: unidad 2c (16124b1) y 2d (6dc6d69, D70) cerradas; unidad 2e (3d650bb, D73) cerrada; unidad 2f (9b24619, D77) cerrada; unidad 2g (2d0875d, D80 y D81) cerrada; unidad 2h (8f408b6, D85) cerrada; unidad 3a (78aa3f8, D89 a D91) aceptada con condiciones: 3b cerrada (9ce6113, D94); 3a2 cerrada (d7407c8, D96); unidad 4 cerrada en sus tres partes (3d9342c, f330c5d y 17d0083; D95 a D99); 3c cerrada (91d0ee5 y b3c1587; D98 a D100); unidad 5 cerrada (ee6d21b, 2a7d564, 845218f y 537f96d; D101 a D103); unidad 6 cerrada (e210301 a 754f9cf; D96, D99 y D104). F3 cerrada como verificación de código con el HEAD 754f9cf: core 778, db 369 con 124 saltadas, contracts 39, mock 225, gateway 515 y web 491; tsc y ESLint del gateway sin errores (D104). Ningún reinicio del gateway antes de la copia en frío con recuento nuevo (D92, D96, D99, D104); unidad 4 (orden, D8); unidad 5 (informe y contador C10; COUNT al leer, D60); unidad 6 (eliminación de scripts, D9, D28, D54). Antes de reiniciar la web: copia fría de la base y migración 0013 (aditiva, D63).
- Commits de la sesión (2026-12-19 y 2026-12-20): d72b8c4 y d339865 (reinicio y visor), bf97d82 (registro), 7bdaeab y 5a0a3f9 (documentos y enlaces), ef87698 (TMPDIR y espera al parar el gateway), e3ffae3 (decisiones), 834a775 (F1), 1dd012b (D37), 8a1c6ac (D43), 29b8536 (corrección de hora), 5a51b46 (D44).
- Riesgos que se vigilan en cada ciclo: restricción, aviso o cierre de sesión de WhatsApp (`estado.log` del navegador y log del gateway). Hasta ahora ninguno. Un diálogo de WhatsApp Web se leyó y era benigno (D36).
- Límite de uso de la cuenta: se agotó dos veces el 2026-12-19 y se restableció a las 00:00 del 2026-12-20. Pendiente no bloqueante en `docs/pendientes-humanos.md`.
- Regla del navegador: se quitó la prohibición de scroll masivo (D44, decisión del usuario). Se mantienen el ritmo humano y los límites de envío de D7 (2 y 2 por ciclo E2E).
- Pendientes humanos no bloqueantes: `docs/pendientes-humanos.md`.
- Próximo paso (F4, sin reinicio todavía): (1) pasada R (§7.3 del diseño, con leerTokenControl; D98); (2) runner de F4 con cierre final de todos los chats antes de medir C8 (D99) y con los reintentos de infraestructura visibles (D103); (3) copia en frío de la base viva y de history.sqlite con la API de respaldo, recuento de los chats que pasan a partial (173 en la copia de prueba), comprobación del mensaje seq 3153 y del primer arranque del token (D92, D96, D100); (4) reinicio de gateway y web: lo decide el director tras (1) a (3). Vigilancia: informe.test.ts (timeout puntual bajo carga; D104).

## Objetivo

- Todos los chats del teléfono importados, con mensajes e historial.
- Sin conversaciones duplicadas entre identidad @lid y número de teléfono.
- Sin estados (status@broadcast) guardados como chats.
- Medios descargados y transcripción funcionando.
- Nombres reales, no "(sin nombre)" ni handles @, salvo que WhatsApp no envíe el nombre.
- Todo verificado con cifras de la base viva.

## Criterios de aceptación (base viva)

| Criterio | Valor objetivo |
|---|---|
| Chats importados | igual al número de chats del teléfono |
| Pares duplicados @lid/número | 0 |
| Estados status@broadcast como chats | 0 |
| Medios con error | 0, o cada error con causa registrada |
| Nombres "(sin nombre)" o handle @ | 0, salvo que WhatsApp no envíe nombre |
| Errores nivel 50 en el proceso actual | 0 |

## Fases

| Fase | Contenido | Estado |
|---|---|---|
| 0 | Línea base con cifras: `~/.cache/mcg-work/fase0-baseline.md` | Hecha. Viva vacía (0 chats, 0 mensajes, 0 medios). Respaldo: 1 chat, 109 mensajes, 12 medios |
| 1 | Captura de eventos crudos de la primera conexión, con prueba y copia fría | Hecha (commits 1e35f39, 27b3bef, 4878157, a9450a4) |
| 2 | Análisis de la captura de la primera conexión | Hecha: **no basta**. 583 chats reales (461 @lid, 102 individuales, 20 grupos), 688 pares @lid→número sin conflictos, 0 `status@broadcast`. Faltan: 68 chats sin historial (solo en `chats.update`) y nombres reales para 391 chats (93 solo con handle, 298 sin fuente). Informe: `~/.cache/mcg-work/fase2/informe.md`. La captura sigue `in_progress` |
| 3 | Desarrollo contra el fixture: importador, enrutado, duplicados, nombres, estados, medios. TDD | Pendiente de diagnóstico (`~/.cache/mcg-work/fase3/`) |
| 4 | Verificación viva: sincronización completa con el informe de fase 0 | Pendiente |
| 5 | Limpieza de temporales y copias fuera de /tmp | Pendiente |

## Estado de procesos (2026-12-18 ~10:30)

- Gateway: `gateway-control.sh` es el único dueño. Pid del lock 1402420 (envoltorio pnpm), node real 1402660. Vinculado con WhatsApp.
- Proceso legado 1003876: terminado por `takeover`.
- Nivel 50 desde el arranque: 1, es el reinicio 515 tras vincular. Ya está corregido en `08483e8`, pero el proceso vivo es anterior y hay que reiniciarlo para verificarlo.

## Estado vivo (10:36 local, copias de solo lectura)

- Web: 413 conversaciones (372 individuales, 28 @lid, 13 grupos, 0 status). 5.039 mensajes, 20 medios stored y 8 con error, todos con causa.
- Gateway: 515 chats (507 complete, 8 importing). Cola: 3.515 mensajes y 2.479 medios pendientes, 0 dead.
- Nombres: 158 casos sin nombre o solo handle en la web. De ellos, 57 tienen nombre real en el gateway: fallo de propagación.
- `conversations.identity_id` no resuelve a `contact_identities` en 413 de 413 filas. Bug de referencia a corregir en fase 3.
- Pendiente de decisión: reinicio del gateway para cargar `08483e8` y `ccea3de`. La captura se reanuda sola (`raw-capture-session.ts:113`), pero hay que esperar a que el historial termine de llegar.
- Organización de desarrollo: "HG" (`f3bab121-…`), creada por el usuario. Script `apps/web/scripts/ensure-dev-org.ts`, commit 38f20aa.

## Plan activo (10:53 local)

Diagnóstico completo: `~/.cache/mcg-work/fase3/diagnostico.md`.

1. **Bucle chat-state (P0, verificado por el director):** 85.150 peticiones acumuladas en app.log, y 373.298 a las 19:01 (creciendo). Hecho en el gateway: `a1acff6` (un único envío en vuelo), `0296f99` (tiempos de espera), `1719af6` y `ccba409` (medio antes de conversación y reintento final), `4bb8327` y `30c14bf` (estados), `639f7c2`, `c8044c3` y `36dbde7` (nombres). Suite del paquete: 277 pruebas en verde. Bloqueo para reiniciar: `packages/core` debe completar el medio en los duplicados (`mergeHistoryPatch`), que pedí al agente web.
2. **Ingesta web (en curso):** filtro de estados en la web, nombres sin handles, y verificación del vínculo `identity_id` (el estado vivo dice 413/413 sin resolver; hay que confirmar si la consulta era correcta).
3. **Reinicio del gateway:** lo hace el director con `gateway-control.sh stop` y `start`, después de commitear el punto 1. La captura se reanuda sola.
4. **Transcripción:** faltan `VOICE_TRANSCRIPTION=whisperx`, `WHISPERX_PYTHON` y `WHISPERX_CLI`. Requiere reiniciar la web. Pendiente.
5. **Verificación viva:** cifras contra los criterios de aceptación, después de 1 a 4.

### Reencolado de medios (14:50 local, HEAD `a34f487`)

- Dry-run en la base viva: 2.480 candidatos (medios done con id ≥ 6.597), 0 escrituras.
- Gateway parado con `gateway-control.sh stop`, reencolado real (`scripts/reencolar-medios.ts --desde 6597`): 2.480 pasados a pending. Gateway arrancado con `start` (pid 2261778, lock tomado).
- Cuatro minutos después: cola de medios done 3.204, pending 233, running 6, dead 3 (antes 2). Ritmo: unos 550 por minuto.
- Chat-state: sin crecimiento desde el reinicio (373.468). Captura `in_progress`, 3.568 registros, 0 fallos. Nivel 50 del proceso nuevo: 0.
- Pendiente: cifra de la web (criterio d) y causa del `dead` nuevo.

### Plan de cierre (todo lo que falta, con responsable)

| Pendiente | Responsable | Estado |
|---|---|---|
| Nombres provisionales (191) | Agente web a907991: script versionado con dry-run, ejecución con la web parada | En curso |
| Medios dead del gateway (3) y 13 pendientes sin causa en web | Agente gateway aa0cf14 | Commit `3478c05`: medio sin URL → `sin_url_en_historial`. Pendiente: opción `--ids` en el reencolado, y reencolar los 13 y el id 788 tras reiniciar |
| Medio de 13 MB con 422 (CHECKSUM_MISMATCH) | Agente web a907991: subir el límite del proxy de Next (10 MB por defecto) | Encargado. Requiere reinicio de la web |
| Dos "ver una vez" con `error_descarga` en vez de `sin_url_en_historial` | Agente web a907991 (packages/core) | Encargado |
| Transcripción de notas de voz (activar, corregir el error sin causa, prueba de humo) | Agente transcripción (nuevo) | En curso |
| Completitud del historial (¿chats sin mensajes?) | Agente completitud (nuevo, solo lectura) | En curso |
| Captura de primera conexión: cerrar con capture-close cuando el historial esté completo, con copia fría verificada | Director | Pendiente |
| Verificación final con todos los criterios a la vez | Director | Pendiente |
| Chats del teléfono (criterio a) | Usuario: cuántos chats ve en WhatsApp (lista completa) | Pendiente de respuesta |
| Seguridad: `GET /api/gateway/qr` sin autenticación en 127.0.0.1 | Agente gateway, después del resto | Pendiente |
| Cambios sin confirmar del QR y el arranque de la web | Usuario decide cómo confirmar (mezclados con trabajo suyo) | Pendiente |
| Limpieza de copias temporales con datos personales en ~/.cache/mcg-work | Director, al final, tras la verificación | Pendiente |

### Ciclo del 19 de diciembre (tarde, ~01:10 local): RAM, commits y correcciones

**RAM y disco.** La RAM llegó a 13 GB usados de 14. Causas: vitest con forks por núcleo en paralelo, copias de bases y worktrees de agentes con `node_modules` duplicado. `/tmp` es tmpfs (RAM) y tenía 4,7 GB. Acciones: borradas 13 worktrees `worktree-agent-*` limpias y sin proceso dentro; borradas cachés y temporales de `/tmp` (`pytest-of-airhon`, `node-compile-cache`, `tsx-1000`, `playwright-transform-cache-1000`, `probe-*`, `audit_dev`, `c4-item5-revision`); movida `integracion-wt` fuera de `/tmp` a `~/.cache/mcg-work/worktrees/` (cambios sin guardar intactos); borrados snapshots de bases de fases cerradas en `~/.cache/mcg-work` (984 MB). Resultado: `/tmp` 1,4 GB, MemAvailable 6,7 GB. Quedan 6 worktrees que no toco (ramas `feat/agentes-*` de otro frente, y 2 con cambios sin guardar). Memoria: `feedback-ram-tmp`.

**Commits nuevos (local, sin push):**
- `3478c05` (gateway): medio sin URL se cierra como `sin_url_en_historial`; un 4xx del almacén no se reintenta.
- `5c04359` (gateway): `reencolar-medios --ids <fichero>`.
- `8dd3cb6` (gateway): un chat `complete` con cursor entrante que nunca se recorrió se reabre y encola backfill. Script `encolar-backfill.ts`. **Pendiente de reinicio y del encolado real de los 54 chats.**
- `9270c24` (web): normalización de nombres con HMAC del JID (export del gateway + script `names:normalize`, dry-run por defecto).
- `c95adff` (web): `/api/media-local/` fuera del proxy de Next (límite de 10 MB). Rompía los medios de más de 10 MB con 422.
- `94dd4fb` (web/core): un duplicado con motivo concreto sustituye al genérico `error_descarga`.
- `e9475a1`, `c75edbc`, `6ff2d6b`, `2209703` (transcripción): motivo real de cada fallo, activación por entorno, pruebas de la cola, documentación.

**Medios.** Los 13 medios sin causa reencolados por `--ids`: 13 en `done` cinco minutos después. Quedan 3 `dead` en el gateway (2 "ver una vez" sin URL, y el 788 con 422 que ahora debería pasar). Pendiente: reencolar esos 3 ids cuando se reinicie el gateway.

**Nombres.** Pendiente de tu confirmación. El dry-run sobre copia da: 312 nombres reales intactos; 58 contactos y 57 chats se completan desde el gateway; 134 contactos y 44 chats se vacían (handles y "(sin nombre)"). La aplicación sobrescribe datos del contacto, así que no la ejecuto sin tu visto bueno.

**Transcripción (corrección del informe del agente).** El agente consultó una Postgres que el lanzador no usa. Con la base real (PGlite): 1.202 notas de voz; **134 tienen audio y están en disco** (`apps/web/data/media/<clave>`, de 6,6 KB a 426 KB). Las 1.068 restantes no tienen audio: 803 `fuera_de_retencion`, 262 `telefono_sin_medio`, 3 sin causa. Activada `VOICE_TRANSCRIPTION=whisperx` en `apps/web/.env.local` (ignorado por git, permisos 600). La web se reinició con el lanzador y el log confirma `transcription.enabled` (modelo `whisperx:small`). Falta medir las 134 transcripciones.

**Historial completo: NO.** Informe `~/.cache/mcg-work/completitud/informe.md`:
- A. 54 chats `complete` con cursor entrante nunca recorridos. Corregido en `8dd3cb6`; pendiente de reinicio y encolado.
- B. 282 chats con solo mensajes propios, nunca pedidos. Hace falta una sonda de ancla propia antes de decidir.
- C. 11 chats sin mensajes y sin ancla.
- D. 69 chats solo en `chats.update`; 68 sin mensajes en la captura.
- E. 364 conversaciones `pending` en la web aunque el gateway las da por completas. 359 por desajuste de identidad: el `chat-state` llega con `@lid` y la conversación tiene el número. **Encargado al agente web** (a907991), en curso.

**Trabajo en curso:** agente web (E) y verificación de los 134 audios. Reinicio del gateway: se hará una vez, al cerrar E, para no cargar código a medias.

### Ciclo del 19 de diciembre (madrugada, ~01:45 local): reinicios y medición

- Commits de cierre de E: `bad37d6` (web: estado @lid aplicado a la conversación de su número, motivo `sin_conversacion`) y `dfe193c` (gateway: cuenta los rechazos y reenvía los estados de chats completos en cada pasada de reconciliación). Suites en verde: gateway 307/307 (`--maxWorkers=2`).
- Reinicios hechos: gateway (pid 2396186, `gateway-control.sh`, MCG_OPERATOR=director) y web (lanzador, desvinculado con `setsid`). Ningún agente editando en ese momento.
- Encolados reales: 54 chats reabiertos (`encolar-backfill.ts`), 3 medios muertos reencolados (`--ids`).
- **Criterio E:** conversaciones `pending` en la web: **364 → 0** (504 `complete`, copia de solo lectura).
- Backfill tras 4 minutos: 223 `done`, 0 pending (incluye los 54).
- Medios: `done` 4.053, pending 307 (la cola incluye los 3 reencolados), running 6. Web: 4 pendientes sin causa (se cerrarán cuando el gateway procese los 3).
- Transcripción (134 notas con audio): **46 transcritas**, 90 en cola, sin errores.
- Gateway (proceso nuevo): nivel 50 = 0. Captura `in_progress`, 3.965 registros, 0 fallos. Bucle de estados: +1.042 desde el reinicio por el reenvío de `dfe193c`; vigilar que no crezca sin tope.
- Estados sin conversación en el proceso nuevo: 11 (esperados: 9 `@lid` sin conversación ni alias, más 2 de medios).

**Sonda del grupo B (resultado, commit `60e8548` para el cursor propio):**
- 10 sondas una a una: **6 con mensajes** (63 mensajes: 31 propios, 32 entrantes), 4 vacías, 0 errores. Las 10 filas `probe|` quedaron `done`; cursores y colas de esos chats no cambiaron.
- Anclas `3EB0`: 5 de 5 respondieron. Otro prefijo: 1 de 5. Muestra pequeña.
- Mensajes de sonda en la web: 0 (salen de la captura cruda, no de la cola). Pendiente de verificar en web.
- Nivel 50 antes y después de la sonda: sin líneas nuevas.
- Decisión del director: la reapertura de los 282 chats se hace **en lotes** (no de golpe) para no disparar el rate guard. El agente añade `--limite` y `--desde` al script. El walk nuevo solo entra tras reiniciar el gateway.

**Ciclo de las 01:15–01:35 (local): reinicios, token QR, lote 1 del grupo B**

- Commits: `248ac04`, `451e072`, `a9516d1` (token del QR: el gateway escribe `qr-token` 0600; la ruta sin token responde 401; la web lo lee en cada consulta), `60e8548` (cursor propio), `06487a9` (lotes `--limite` y `--desde`).
- Reinicios: gateway (pid 2436365, luego 2447298) y web con el lanzador. Gateway con token: 401 sin cabecera, 200 con el token del fichero.
- Transcripción: **88 de 136** notas transcritas tras el reinicio (antes 46); sin errores.
- Medios: `done` 4.226, pending 133, running 6, **dead 1** (id 22475, `fetch failed` tras 5 intentos). Causa registrada; pendiente comprobar que llega a la web como `error_descarga` o equivalente.
- Backfill: 283 `done` (233 + 50 del lote), 0 pending.
- **Lote 1 del grupo B (50 chats, `--limite 50`):** dry-run 282 elegibles, lote 50 (8 con `3EB0`, 42 con otro prefijo). Aplicado con el gateway parado. Tras 4 minutos: 109 peticiones bajo demanda con respuesta, 52 chats `chat_complete`, nivel 50 = 0, sin eventos de rate guard.
- **Incidente de captura:** un gateway de prueba (token, puerto 18080) escribió una sesión propia (`10cd5568`) en la raíz real de captura, porque no fijó `MCG_CAPTURE_DIR`. El gateway real reanudó su sesión (`1eb7cb15`, 3.987 registros). La carpeta huérfana se movió a `~/.cache/mcg-work/captura-huerfana-prueba-19dic/`. **Queda una copia de checkpoints en `~/.cache/mcg-backups/captures/2026-12-19-primera-conexion.checkpoints`** (2 ficheros, 1 registro). No la borro sin tu confirmación. Regla nueva: cualquier prueba o arranque de prueba del gateway debe fijar `MCG_CAPTURE_DIR` y `MCG_CAPTURE_COLD_DIR` a rutas de trabajo.
- Lotes restantes del grupo B: 232 chats en 5 lotes (50, 50, 50, 50, 32), cada uno con dry-run, reinicio controlado y medición de 4 minutos.

**Grupo B: reapertura completa por lotes (01:33–02:10 local)**

- Seis lotes (50, 50, 50, 50, 50, 32), cada uno con dry-run y comprobación automática de elegibles y lote esperados; aplicados con el gateway parado y reiniciado después. Cursor del último lote en `~/.cache/mcg-work/encolar-backfill-propio/ultimo-id-lote-1.txt` (chmod 600, sin identificadores aquí).
- Tras cada lote: nivel 50 = **0** en el proceso vivo, **0** eventos de rate guard. Bucle de estados: +1.042 a +1.092 por reinicio (reenvío de la pasada de arranque, acotado); sin crecimiento entre reinicios.
- Cola de backfill al final: **515 `done`, 0 pendientes**. Los 282 chats del grupo B están reabiertos y recorridos.
- **Completitud (cruce de solo lectura, conteos):** gateway 516 chats; 505 con conversación web y ≥1 mensaje; 0 con conversación vacía; 11 sin mensajes en ninguna parte (grupo C). Mensajes del gateway: 21.294, **0 ausentes en web**. Routing distinto del JID en 360 chats (esperado: alias @lid→número).
- **Medio dead 22475 (causa de raíz, no transitoria):** es un sticker de hace unos siete meses, con `url` genérico y `directPath` caducado. La retención de 30 días solo se aplica tras un error HTTP de caducidad; un `fetch failed` sin código se reintenta 5 veces y muere como `history.dead` (nivel 50). Reencolado una vez: volvió a morir igual. **Encargado al agente de gateway:** cerrar como `fuera_de_retencion` antes de descargar (prueba roja primero; un medio reciente con fallo de red sigue reintentándose). Después: reinicio y reencolado de ese id.
- Transcripción: **136 de 136** notas con audio, todas `transcrita`.
- Captura de ayer (`1eb7cb15`): `in_progress`, 5.142 registros, 0 fallos. No cerrada todavía.
- Quedan grupos C y D sin acción de sincronización: C (11 chats) no tiene ancla ni mensajes; D (69 chats) solo aparece en `chats.update`, sin mensajes en la captura.

**Medio 22475 cerrado (commit `db69cfd`, retención antes de descargar):** la regla cierra como `fuera_de_retencion` los medios de más de 30 días sin descargarlos. Reencolado: `done` al primer intento, sin error. En web: causa `fuera_de_retencion`, sin objeto. Nivel 50 del proceso nuevo: 0. Riesgo aceptado por el director: en la web hay 1 medio de más de 30 días con objeto subido, de 2.917; la regla no lo volvería a intentar. Si se quiere recuperar esa clase, se hace con un único intento sin reintentos (no implementado).

**Tabla de criterios (copia fresca de la web, 19 dic ~02:30 local):**

| Criterio | Resultado | Estado |
|---|---|---|
| Chats importados = chats del teléfono | Gateway 516; web 504 conversaciones | **No verificable sin el recuento del teléfono** (pendiente del usuario) |
| Duplicados @lid/número = 0 | 0 contactos con más de una conversación | Cumple |
| Estados `status@broadcast` como chats = 0 | 0 | Cumple |
| Medios: errores = 0 o con causa | 0 sin causa ni objeto (de 5.422). Cola: 0 pending, 0 dead | Cumple |
| Nombres sin "(sin nombre)" ni @handle | 139 contactos y 49 conversaciones (antes 191) | **No cumple**: falta la normalización (requiere confirmación) |
| Nivel 50 del proceso actual = 0 | 0 | Cumple |

Extra: transcripción 136/136 notas transcritas; historial: grupos A y B recorridos (cola 515 `done`), grupo C (11 chats sin mensajes) y D (69 chats sin mensajes en captura) sin acción posible.

**Estado al cierre de este ciclo (19 dic, ~02:40 local). Todo lo técnico está hecho; quedan decisiones del usuario:**
- Hecho: grupo B reabierto y recorrido (282); medio 22475 cerrado (`db69cfd`); seguridad del QR con token (`248ac04`, `451e072`, `a9516d1`); transcripción 136/136; criterios de duplicados, estados, medios y nivel 50 cumplidos.
- Grupos C (11 chats sin mensajes ni ancla) y D (69 chats sin mensajes en la captura): sin acción posible de sincronización.
- **Pendiente del usuario, no se ejecuta sin su confirmación:**
  1. Aplicar la normalización de nombres en la base viva (`names:normalize --aplicar`): 139 contactos y 49 conversaciones todavía con handle o "(sin nombre)".
  2. Cerrar la captura de primera conexión (`capture-close`): sesión `1eb7cb15`, 5.169 registros, 0 fallos, `in_progress`.
  3. Borrar los 2 ficheros de checkpoint de la sesión de prueba en `~/.cache/mcg-backups/captures/2026-12-19-primera-conexion.checkpoints`.
  4. Recuento de chats del teléfono (criterio de chats importados).
  5. Cambios sin commitear de la web y del gateway (`config.ts`, `index.ts`, `pairing.ts`, `device-pairing.ts`, y los de `apps/web`): cómo confirmarlos.

### Medición del 19 de diciembre (00:35 local de la máquina)

- Gateway: cola de medios done 3.443, pending 0, running 0, dead 3. Causas de los dead: 2 con "imageMessage is not a media message" y 1 con "PUT de medio rechazado: 422". Chat-state sin crecer (373.468). Captura `in_progress`, 3.568 registros, 0 fallos. Nivel 50 del proceso nuevo: 0.
- Web (copia de solo lectura): 3.456 medios; 352 con objeto; 3.091 con causa; **13 pendientes sin causa** (antes 2.475; criterio d en curso).
- Web, nombres: **191 provisionales** (sin cambio), de ellos 100 con handle. El código nuevo impide escribirlos, pero los guardados no cambian. Encargado un script versionado de normalización con dry-run, para ejecutar con la web parada (PGlite admite un solo escritor).
- Encargado al gateway: confirmar que los 3 dead publican causa a la web, y la causa de "is not a media message".

### Verificación viva (14:27 local, copias de solo lectura, informe `~/.cache/mcg-work/verif/informe.md`)

| Criterio | Cifra | Veredicto |
|---|---|---|
| a. Chats = teléfono | Web 504 conversaciones; gateway 516 (todos complete) | No verificable contra el teléfono. Diferencia de 12 (11 sin mensajes importables, 1 fusión) |
| b. Duplicados @lid/número = 0 | Web 0; gateway 1 par, fusionado en web | Cumple |
| c. status@broadcast = 0 | 0 en todas las tablas | Cumple |
| d. Medios con error = 0 o con causa | 604 no disponibles con causa; 2.172 sin objeto ni causa (2.083 done en cola sin reflejo, todos con id ≥ 6.597) | **No cumple** |
| e. Nombres | 191 contactos provisionales (100 handle, 91 "(sin nombre)"); 56 nombres útiles del gateway sin llegar a web | **No cumple** |
| f. Nivel 50 proceso actual = 0 | 0 en el proceso 2118861 | Cumple |

Causa del desfase de (d) y (e): el proceso web arrancó a las 09:43:59 y ejecutaba código viejo de core y db. **Web reiniciada a las 14:35:22** (pid 2241713). Los medios done ya marcados no se republican solos: encargado al gateway un script versionado de reencolado. La web debe completar también los duplicados con causa de no disponible: encargado a packages/core.

### Ciclo de seguimiento (14:24–14:27 local, sin reinicio nuevo)

- Chat-state: 41 peticiones en el minuto anterior y 1 hace nueve minutos. Controlado.
- Cola de medios: a 14:24 done 1.868, pending 1.570. Dos minutos después done 2.725, pending 713, running 6 (las mismas filas reclamadas por los carriles).
- Captura: `in_progress`, 3.502 registros, 0 fallos de escritura.
- Nivel 50 en el proceso nuevo (pid 2118861): 0.
- Nuevo error de cola: `"imageMessage" message is not a media message` en reintentos de descarga. Pendiente de agrupar por causa. Lo mide un sub agente de verificación (`~/.cache/mcg-work/verif/informe.md`).

### Causa real del atasco de medios (resuelta)

- El timestamp de un medio en la cola llegaba como texto, así que la ventana de retención nunca se aplicaba. Cada medio antiguo esperaba 120 s por un reenvío que no llegaba, con 6 carriles, unos 3 por minuto. Corregido en `9710b0a`.
- El reconciliador preguntaba por el LID de un chat enrutado al número y reabría 44 chats cada hora. Corregido en `0c459a5`.

### Segundo reinicio (14:30 local, HEAD `14c5e29`, pid 2118613)

- Suite del gateway: 281 pruebas en verde.
- Medios en 3 minutos: done 798 → 1.778; pending 2.640 → 1.660. Avanzan.
- Captura reanudada: 3.502 registros, 0 fallos de escritura.
- Errores nivel 50 en el proceso nuevo: 0.
- Pendiente: 6 filas `running` (se reclaman en cada carril) y los 604 medios "no disponibles" de la web, que hay que comprobar que tienen causa.

### Reinicio del gateway (14:10 local, `gateway-control.sh`, MCG_OPERATOR=director)

- Parado 1402420, arrancado pid 1999380 (node 1999596), con lock tomado.
- Captura reanudada (`raw_capture.resumed`): 3.317 registros, 0 fallos de escritura.
- Bucle chat-state: bajó de miles a 11–32 peticiones por minuto. Vigilar en el siguiente ciclo.
- Medios: sin avance. Cola media: done 774, pending 2.664, running 6. Causas en investigación: filas `running` de un proceso anterior (posible falta de devolverlas a pending al arrancar) y reintentos con `socket_no_conectado`.
- Reconciliador: 44 chats reabiertos por `sin_conversacion`. Resuelto: la web sí los persiste. El `appMessages: 0` era un fallo de verificación (buscaba por `@lid` en vez de por el alias), corregido en `d90a2a0`. Cifras de la copia viva: 504 conversaciones (antes 413), 782 mensajes de esos chats presentes en la web.
- Medios en la base viva: 972 mensajes con medio. 350 con objeto, 18 pendientes sin motivo y 604 no disponibles. Pendiente: confirmar que cada uno de los 604 tiene causa registrada (criterio de aceptación).
- Errores nivel 50 en el proceso nuevo: 0.

## Pendiente de decisión o de commit

- El cableado del QR (`estado-canal-lectura.ts`, `qr-image.ts`, `strings.ts`) y el arranque de la web (`gateway-arranque.ts`, `gateway-proceso.ts`) están sin commitear, mezclados con trabajo ajeno del usuario. Hay que commitearlos juntos o dejarlos al usuario.
- `takeover` debe señalizar el grupo de procesos (en curso).
- Seguridad: `GET /api/gateway/qr` no exige autenticación en 127.0.0.1. Propuesta: token compartido entre web y gateway.

## Reglas de operación

- Un solo dueño para reiniciar el gateway: scripts/gateway-control.sh, con lock por fichero y registro de quién arranca (MCG_OPERATOR). Nadie más reinicia el proceso.
- Ninguna base ni fichero cifrado se edita a mano. Todo cambio pasa por código de la aplicación o un script versionado.
- Datos del usuario que no se borran sin confirmación: el fixture de primera conexión, la captura y la copia ~/.cache/mcg-backups/terreno-20261218-093917.
- Temporales y copias de trabajo en ~/.cache/mcg-work/, nunca en /tmp.
- Commits locales en español con la línea `Co-Authored-By: Claude Haiku 5.5 <noreply@anthropic.com>`. Sin push.
- El árbol de trabajo tiene cambios ajenos sin commitear. Cada commit incluye solo los hunks propios.
- Número de prueba autorizado para envíos y recepciones: 3126314409 (JID 573126314409@s.whatsapp.net). Lo indica el usuario el 2026-12-19. Fuera de la propia cuenta, el único destino permitido es este número.

- Sub-agentes: ninguno borra directorios compartidos (informes/, logs/, docs/). Solo borran sus propios ficheros (D23).

## Registro de decisiones

- Fase 1 antes del escaneo: el usuario escanea el QR solo cuando la captura está verificada.
- Lo que WhatsApp envía en la primera conexión es la única fuente de historial. Una sesión vinculada no lo reenvía.

## Estado de corte (2026-12-20, 10:00 hora de Bogotá, límite de uso alcanzado)

- Repositorio: HEAD `755f819`, árbol limpio. Los dos agentes de F4 que se cortaron (plan de la réplica y `pipeline base-nueva`) no dejaron cambios en disco.
- Cerrado: F1, F2 y F3 como verificación de código (D104). Suites integradas en `754f9cf`: core 778; db 369 pasan y 124 saltadas (sin servidor PostgreSQL); contracts 39; mock 225; gateway 515; web 491. tsc sin errores y ESLint del gateway sin errores.
- Vivo: el gateway (8080) responde 200, pero con el código anterior; la web también es la antigua. No se han reiniciado. En la base viva hay 5 ficheros modificados desde medianoche (de 00:40 a 10:01), escritos por el proceso web vivo (next-server, PID 2871820); no lo he investigado a fondo.
- F4 pendiente, de construcción: base vacía (`pipeline base-nueva`, §7.2); driver de la réplica A/B con la captura, en el gateway (`replay`, §7.4); comparador C1 (§7.5); cierre final de todos los chats antes de medir C8 (D99); pasada R con red viva (§7.3, necesita el token de D98); comparación de solo lectura con WhatsApp Web (§7.6).
- F4 pendiente, en vivo y con decisión del usuario: copia en frío de la base viva y de `history.sqlite`; reinicio del gateway y la web (aplica las migraciones 3a, 3a2, 3b y 0013); comprobar el mensaje seq 3153 (fecha de 1970) y el primer arranque del token (D100); recuento de chats a partial (173 en la copia de prueba).
- F5 (E2E: 2 mensajes a la cuenta propia y 2 al número de pruebas, con respuesta humana en el teléfono) y F6 (informe final y limpieza de `~/.cache/mcg-work/`): sin empezar.
- Preferencia del usuario: no enviar mensajes de WhatsApp salvo petición explícita, y revisar antes de continuar.
- Memoria para una sesión nueva: este documento, `docs/decisiones-director.md` (D1 a D104), `docs/pendientes-humanos.md` y `docs/diseno-pipeline.md` (§7 y §8).

## Alcance recortado (vigente desde D105, 2026-12-20)

**Objetivo bloqueante:** con el gateway encendido, cada mensaje entra una sola vez, en orden y en su chat, y la bandeja se ordena por último mensaje. Si el gateway se apaga durante horas, al volver se recupera lo que WhatsApp entregue, sin duplicados, y lo no recuperable queda registrado con su causa. El histórico antiguo no bloquea.

**Criterios bloqueantes**
- **R1 Sin duplicados.** Cero filas repetidas por (organización, canal, providerMessageId) en messages. Cero pares de conversaciones de un mismo número (teléfono o mapeo @lid). Medida: consultas de solo lectura sobre una copia en frío.
- **R2 Cronología.** Por chat, seq consecutivo desde 1, sin huecos ni repetidos, en el mismo orden que (occurredAt, providerMessageId). Cero mensajes con fecha fuera de [2001, 2100). Cero chats con mensajes y lastMessageAt NULL. Medida: copia en frío.
- **R3 Bandeja.** Los 20 primeros chats por (coalesce(lastMessageAt, createdAt) desc, id desc), la clave que aplica la bandeja (D111), coinciden en orden con WhatsApp Web en el momento de la comprobación. Solo lectura y ritmo humano (D6). Si WhatsApp reordena durante la comparación, se repite.
- **R4 Apagón.** Con el gateway parado T, el usuario envía N mensajes, dentro de D7. Al reencender: N de N recibidos, 0 duplicados, orden correcto y visibles en 5 minutos como máximo tras la reconexión. Primero T = 15 min y después T = 2 h.
- **R5 Huecos.** Cada mensaje no recuperable aparece en el informe con un motivo de una lista cerrada. Cero huecos sin motivo.
- **R6 Escrituras.** Cero escrituras en la base viva fuera del pipeline. La prueba de arquitectura pipeline-sin-escrituras-externas sigue en verde.
- **R7 Estabilidad.** 48 horas con el gateway encendido, sin reinicios no planeados, sin intervenciones manuales (C10) y sin elementos dead sin revisar.

**Regresión, no bloquea producción:** C1 mínimo. La misma secuencia de eventos capturados, procesada dos veces en bases temporales, da el mismo hash por tabla.

**Aparcado:** C2 y C8 completos; C4 y C5 del histórico antiguo; pasada R y comparación completa con WhatsApp Web (§7.3 y §7.6 del diseño); réplicas A y B con red grabada.

**Unidades**
- **U1 (solo lectura).** Qué proceso escribe los cinco ficheros de la base viva modificados desde las 00:40 y si es tráfico normal o un bucle. Fuentes: logs de la web y del gateway y metadatos de ficheros. Prohibido abrir PGlite desde otro proceso. Informe de 12 líneas.
- **U2.** C1 mínimo: prueba en proceso con PGlite temporal, sin red y sin procesos vivos.
- **U3.** Copia en frío de la base viva y de history.sqlite (requiere A1). Medida de R1 a R3 sobre la copia.
- **U4.** Diseño de la resincronización tras apagón: ancla por chat, recorrido hacia atrás hasta el último mensaje conocido, topes de profundidad y de tiempo, huecos con motivo. Lo decide el director (D107).
- **U5.** Implementación con pruebas: resincronización acotada y corrección del estado sucio (recalcular el último mensaje, reordenar todos los chats y normalizar seq con etapas del pipeline). Primero sobre la copia; la base viva solo con A2.
- **U6.** Reinicio de gateway y web con código nuevo, con las migraciones 3a, 3a2, 3b y 0013 (requiere A1 y copia previa). Después, R4 con T = 15 min y luego T = 2 h (requiere A3).
- **U7.** R7: 48 horas de vigilancia con registro de reinicios, intervenciones y cola dead.
- **U8.** Informe corto con R1 a R7 y limpieza de `~/.cache/mcg-work/` (no /tmp).

**Aprobaciones del usuario**
- **A1:** parada breve de web y gateway para la copia y el reinicio.
- **A2:** escritura de correcciones en la base viva.
- **A3:** envío de mensajes desde el teléfono y la cuenta propia durante R4 (D7).
Todo lo demás lo decide el director. La captura de primera conexión se mantiene abierta.

### Estado 2026-12-20 12:40

- U1 hecha (proceso 2871820 y bucle del gateway).
- U2b hecha (C1 IGUALES).
- U6a hecha (503 corregido).
- U6 en curso (cola 115 y bajando).
- Pendiente: U4 (diseño de resincronización en curso), R3 frente a WhatsApp Web, R4 con teléfono (A3), R7 48 horas, y estado partial del historial.
- U5 hecha en copia (bf03cf1, 6ad8f9d); R1 cumple; R2 no cumplía antes y cumple en copia tras reparar; pendiente la base viva (D113) y la verificación final de la cola del gateway.

### Estado 2026-12-20 13:22

- Base viva reparada y web con HEAD (D114); cola del gateway a cero desde 13:18.

### Estado 2026-12-20 22:17 (U4b, cierre de D115)

- U4 en HEAD: recuperación tras apagón con armado en cada reconexión tras más de 60 s, y completitud acotada al tramo reciente (D116). Pruebas dirigidas de la recuperación: 16 en gateway-baileys, más 6 del almacén.
- Replay de validación de U4: no cerrado (D116). La captura no tiene ventana con 50 o más mensajes ingeribles y cobertura del 100 %. Ventana de diagnóstico 16:14:00–16:16:00 UTC, con causa de la diferencia documentada.
- Pendiente: reinicio de la gateway para que U4 entre en vigor (D117); R4 con teléfono (A3); latencia real; R3 frente a WhatsApp Web; R7 48 horas.

### Estado 2026-12-21 02:58 (U4c, D118)

- Comparador del replay por clave natural (clave-natural.ts): el hash ya no depende de los uuid del contador. Replay C1 de la captura congelada (prefijo 2575): dos pasadas con sha256 130135d0… iguales; R1 y R2 en 0.
- Arnés de apagón sintético (apagon-sintetico.ts, recuperación real del gateway con red simulada): 60 mensajes, ventana de 20; hash por clave natural igual, cobertura 20 de 20, R1, R2 y R5 en 0. Casos negativos: omisión silenciosa (hash distinto, hueco sin motivo) y timeout de página (hash distinto, motivo sin_bloque_on_demand).
- Validación A con la captura real: no disponible (sin ventana de 50 o más mensajes en vivo con cobertura completa; D116). No está aprobada.
- Suites completas: gateway 539 de 539, web 515 de 515, db 373 pasadas y 125 saltadas (sin DATABASE_URL_TEST).
- Pendiente: reinicio de la gateway para que U4 entre en vigor (D117); R4 con teléfono (A3) y latencia real; R3 frente a WhatsApp Web; R7 48 horas.

### Estado 2026-12-21 03:25

- Procesos reiniciados con HEAD `6641a7e` (D119): web y gateway, con copias en frío previas.
- Cola en draining: 51 a las 03:22.
- Anclas firmadas: pendientes de comprobar (la firma HMAC no tiene aún un 200 verificado).
- Reloj de R7 (48 h sin reinicios no planeados): EMPIEZA a las 03:22 del 21-12, tras la última parada planeada. Ese reloj se reinicia con cualquier reinicio no planeado.
- Pendiente: R4 con teléfono (A3) y latencia real; R3 frente a WhatsApp Web; R7 48 horas (en curso desde 03:22 del 21-12).

### Estado 2026-12-21 04:27 (D120, corrección de la completitud)

- Commit c7e0e63 (gateway): un chat sin tráfico tras reconectar conserva su estado; la completitud sale de completo_backfill; recálculo único e idempotente en la migración del almacén (marca recalculo_completitud = d120).
- Cifra de complete, partial y sin motivo (chats del historial del gateway): antes 0 / 516 / 0 (en la copia en frío de las 03:49, 220 con completo_backfill = 1); después 220 / 296 / 0 (validado en copia; en vivo, GET chatsComplete = 220 a las 04:26, partial 296 por inferencia de la copia).
- Reinicio planeado del gateway: parado 03:49:41 con cola 0/0; copia en frío en ~/.cache/mcg-backups/2026-12-21-pre-d120/ (sha256 7fe43d6c…, quick_check ok); arrancado 03:50:29. WhatsApp conectado sin QR. TypeError 0 y history.dead 0 en el proceso nuevo. Cola 0/0 a las 04:26.
- Pruebas: 18 nuevas y 2 corregidas. Suites: gateway 557 de 557, web 515 de 515.
- Pendiente: R4 con teléfono (A3) y latencia real; R3 frente a WhatsApp Web; R7 48 horas (el reloj no se reinicia con este reinicio planeado); estado de la web por la reconciliación (no medido en su base).
