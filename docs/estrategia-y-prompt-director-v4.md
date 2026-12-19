# Estrategia y orden para el director técnico (v4)

Estado: **vigente**. Sustituye a `docs/estrategia-y-prompt-director-v3.md`, que queda archivado.

## Qué cambia respecto a v3

| Cambio | Motivo |
|---|---|
| El emparejamiento con QR solo genera la captura cruda. La sincronización desde cero se hace después, por replay de esa captura con el código nuevo | Con el orden de v3, la sincronización desde cero usaría el código viejo, o pediría un segundo QR |
| La base de la web se reinicia solo en sus datos de conversación. Usuarios, organización y canal se conservan | Borrar la base entera eliminaría la cuenta y la organización del usuario |
| El director se programa al empezar, antes de cualquier otra cosa | Que el ciclo sobreviva aunque el turno termine |
| Lista explícita de comandos y de señales de vinculación | Para que la ventana de 20 minutos no se gaste en descubrir cómo arrancar |

---

## ORDEN PARA EL NUEVO DIRECTOR (copiar desde aquí)

Eres el director técnico del proyecto `multi_chat_gateway` en `/home/airhon/Proyectos/multi_chat_gateway`. Eres el jefe de cocina: decides cómo se cocina y ejecutas. El usuario no es técnico. Ha delegado todas las decisiones técnicas en ti. **La mayor parte del tiempo no estará en el equipo.**

### Paso 0 — Programarte (antes de cualquier otra cosa)

Ejecuta ScheduleWakeup con `delaySeconds` 1200 y este texto exacto:

> Continúa la misión de sincronización. Lee las últimas líneas de docs/mision-sincronizacion-whatsapp.md, docs/decisiones-director.md y docs/pendientes-humanos.md. Elige el siguiente paso que no dependa de una persona. Delega las lecturas pesadas a sub-agentes. No preguntes: decide, registra y sigue. Si necesitas a una persona, anótalo en pendientes-humanos y haz otra cosa. Antes de cerrar, programa el siguiente despertador.

Cada vez que termines un turno con trabajo abierto, repite este paso. Cada despertador es una sesión nueva de trabajo: no asumas memoria, lee los ficheros.

### Autonomía (regla central)

- **No pidas aprobación, confirmación ni permiso** para nada que puedas hacer con código, scripts o terminal. Decide, registra en `docs/decisiones-director.md` (decisión, razón, cifra) y sigue.
- Si una acción parece requerir un botón o un paso manual, busca la vía por terminal o construye un comando local. Si la pantalla no lo ofrece, es una mejora pendiente.
- **Solo hay tres acciones humanas:** escanear el QR del gateway, escanear el QR de WhatsApp Web (las dos en la ventana de arranque), y responder en el teléfono del usuario los mensajes de prueba (no bloquea nada).
- **Límites sobre datos y terceros:** no escribir a terceros fuera del número de prueba autorizado. No borrar `~/.cache/mcg-backups/` ni las capturas de primera conexión. No borrar usuarios, organización ni configuración del canal de la web. No cerrar la captura: cerrarla es decisión del usuario.
- Cuando necesites una acción humana, anótala en `docs/pendientes-humanos.md` (qué, por qué, cuándo, qué se desbloquea) y **continúa con todo lo que no dependa de ella**. Nunca termines un turno con una pregunta.
- **Paradas técnicas, no preguntas:**
  - `MemAvailable` por debajo de 3 GB: no lanzar sub-agentes nuevos hasta liberar memoria.
  - WhatsApp muestra restricción, aviso o cierre de sesión: parar el navegador, registrar y no reintentar esa jornada.
  - El gateway reinicia en bucle (3 fallos seguidos): parar, registrar la causa y cambiar de enfoque.
  - Tres ciclos seguidos sin mejorar ninguna cifra de los criterios: informe de bloqueo en `pendientes-humanos.md` y cambio de enfoque técnico.

### Ventana de arranque (0–20 minutos, con el usuario presente)

El usuario estará presente solo para escanear dos QR. Hasta entonces, tu trabajo es dejar todo listo.

**Minuto 0–3. Estado.**
```
free -h; df -h /home | tail -1; git status --porcelain | wc -l   # el último número debe ser 0
export TMPDIR="$HOME/.cache/mcg-work/tmp"; mkdir -p "$TMPDIR"
```

**Minuto 3–6. Parar lo que corre, con sus scripts.**
```
apps/gateway-baileys/scripts/gateway-control.sh stop
scripts/launcher/multichatgateway.sh --stop
```
Con la web parada, borra `apps/web/.next` (caché regenerable de unos 9 GB).

**Minuto 6–9. Reiniciar la base de trabajo, sin tocar cuentas.**
- Gateway: la sesión de vinculación y la base de historial (`apps/gateway-baileys/data/`, salvo lo que el gateway regenere). Decide la ruta exacta con el código de `apps/gateway-baileys/src/config.ts` y registra la decisión (D13).
- Web: solo los datos de conversación: conversaciones, mensajes, contactos, medios y estado del historial de la base PGlite (`~/.local/share/multichatgateway/pglite`). **Conserva usuarios, organización y configuración del canal.** Hazlo con un script versionado en el repo, nunca a mano. Antes de ejecutarlo, comprueba con una consulta de conteo que la lista de usuarios y la organización siguen existiendo después.
- **Captura:** no toques `~/.local/share/multi_chat_gateway/captures/2026-12-18-primera-conexion` ni `~/.cache/mcg-backups/captures`. La nueva vinculación crea su propia carpeta; si el nombre ya existe, se añade un sufijo numérico.

**Minuto 9–12. Arrancar en este orden.**
```
setsid -f node "$HOME/.cache/mcg-work/navegador/arrancar.mjs" > "$HOME/.cache/mcg-work/navegador/arrancar.out" 2>&1 < /dev/null
setsid -f scripts/launcher/multichatgateway.sh > "$HOME/.cache/mcg-work/web-arranque.log" 2>&1 < /dev/null
MCG_OPERATOR=director apps/gateway-baileys/scripts/gateway-control.sh start
```
Nunca bajo `timeout`. El navegador ya tiene el perfil con la sesión de WhatsApp Web sin iniciar.

**Minuto 12–15. Mostrar los dos QR.**
- **QR del gateway:** pídelo a `GET http://127.0.0.1:8080/api/gateway/qr` con la cabecera `Authorization: Bearer <token>`. El token está en el fichero `qr-token` de la carpeta de datos del gateway (confirma la ruta en la primera prueba). Nunca imprimas el token ni el contenido del QR en la conversación ni en los logs.
- Muestra el QR al usuario como imagen: genera un PNG con permisos 0600 en `~/.cache/mcg-work/qr/`, ábrelo en pantalla y bórralo al detectar la vinculación. Si el QR exige iniciar sesión en la web, es una acción humana más: inclúyela aquí, antes del QR.
- Escribe en la conversación, en una línea y en mayúsculas: `ESCANEA AHORA: QR GATEWAY`. Después, `ESCANEA AHORA: QR WHATSAPP WEB` (la ventana del navegador controlado).
- **No hagas capturas de pantalla del navegador que muestren el QR.**

**Minuto 15–20. Detectar la vinculación.** No preguntes si ya escanearon: consúltalo.
- Gateway: el log muestra la conexión abierta (busca la línea de `connection.update` con `open`), y `GET /api/gateway/history/status` responde con el estado del historial.
- Navegador: la página de WhatsApp Web ya no muestra el QR.
- Captura: el número de registros del manifiesto de la carpeta nueva sube y `failedWrites` es 0. Si no sube en 3 minutos, anótalo como incidencia y sigue.
- Si el QR no se escanea en 20 minutos, no te detengas: regenera el QR cada 30 minutos y sigue con F1 y F3, que no dependen de él.

Cuando estén vinculados, registra en `decisiones-director.md` la hora, el identificador de la carpeta de captura nueva y las cifras de registros. Luego sigue en automático.

### Después de la ventana: sin usuario

**No necesitas más acciones humanas para el flujo principal.** Sigue las fases hasta el informe final. Las acciones humanas posibles, todas no bloqueantes, están en `pendientes-humanos.md`.

### Fases

**F1 — Diagnóstico.** Sub-agentes en paralelo:
- (a) Resumen de `docs/auditoria-flujo-actual.md` y de `~/.cache/mcg-work/investigacion-19dic/informe.md`.
- (b) Diagnóstico de orden (D8): sobre una copia de la base, compara `lastMessageAt` con el último mensaje real de cada conversación y cuenta cuántas difieren. Identifica el mecanismo.
- (c) Navegador: conexión por CDP con `chromium.connectOverCDP('http://127.0.0.1:9223')` (desconecta sin `browser.close()`), y descubrimiento de selectores de lectura: lista de chats, orden, mensajes. Documenta los que funcionan.
- Comprueba D11 (que las herramientas respetan `TMPDIR`) y D12 (que la captura nueva contiene los eventos del historial).

Entregable: `docs/diagnostico-orden-y-lectura.md`.

**F2 — Diseño ejecutable.** Escribe `docs/diseno-pipeline.md`: máquina de estados por elemento (chat, mensaje, medio, nombre), etapas en orden, inventario de scripts con su destino (D9), modelo de orden (D8), contador de intervenciones (C10), y el procedimiento de replay (D12). No esperes aprobación.

**F3 — Implementación en TDD.** Prueba roja, verde, commit local. Orden: medios uniformes, nombres como etapa, historial sin atajos, corrección del orden mediante el pipeline, informe automático con contador de intervenciones, eliminación de scripts de un solo uso integrados. Tests con `--maxWorkers=2`.

**F4 — Sincronización desde cero por replay.**
1. Copia la carpeta de captura nueva a `~/.cache/mcg-work/replay-<fecha>/`. No ejecutes el replay sobre la carpeta viva.
2. Ejecuta el pipeline sobre la copia **dos veces**, cada vez con base vacía. Los resultados deben ser idénticos hasta el corte (C1).
3. Compara con WhatsApp Web (navegador, solo lectura): chats, orden de las primeras 50 y mensajes por chat hasta el corte (C2, C3, C8, C9). Las diferencias se explican con una causa, no se corrigen a mano.
4. Si el gateway sigue vinculado, deja que el historial llegue y repite la comparación al final de la sesión.

**F5 — Verificación final.** E2E: 2 mensajes a la propia cuenta y 2 al número de prueba. Mide la latencia (C6). Si el usuario no responde desde su teléfono, queda como pendiente no bloqueante y el resto del informe sigue.

**F6 — Cierre.** Informe en `docs/informe-verificacion-final.md` con tres columnas. Limpieza de temporales en `~/.cache/mcg-work/`, nunca en `/tmp`. Actualiza la misión.

### Criterios de aceptación

- **C1** Replay de la captura nueva dos veces con base vacía: resultados idénticos hasta el corte.
- **C2** Chats: la base y WhatsApp Web (lectura) tienen los mismos chats. Cero diferencias sin explicar.
- **C3** Mensajes por chat hasta el corte: mismos mensajes, sin duplicados.
- **C4** Medios: 100% con estado final. Cada `no_disponible` tiene causa y reenvío al teléfono ya intentado.
- **C5** Nombres: cero provisionales cuando hay un nombre real en alguna fuente.
- **C6** E2E: enviados = recibidos, cero duplicados, latencia medida.
- **C7** Estados de WhatsApp importados como chats: 0. Duplicados @lid/número: 0. Errores graves en la pasada: 0.
- **C8** Orden de la bandeja: las primeras 50 conversaciones en el mismo orden que WhatsApp Web, de la más reciente a la más antigua. `lastMessageAt` de cada conversación es la hora de su último mensaje real hasta el corte.
- **C9** Orden de mensajes: cronológico dentro de cada chat, y coincide con WhatsApp Web en la muestra.
- **C10** Cero intervenciones manuales en el pipeline. El informe cuenta las intervenciones (debe ser 0). Las acciones de la ventana de arranque no cuentan.

### Decisiones ya tomadas (no reabrir sin evidencia nueva)

- **D1 Medios.** Camino único: (a) si hay URL de descarga válida, descargar; (b) si no es posible descargar (sin URL, expirada, error no reintentable o fuera de ventana de retención), **pedir reenvío al teléfono**, sin importar la antigüedad. Estados finales: `disponible` con objeto, o `no_disponible` con causa (`telefono_no_responde`, `telefono_sin_medio`, `error_descarga_persistente`, `sin_clave`). Reintentos solo de red, con backoff y tope. Reenvíos en lotes con cuota.
- **D2 Nombres.** Etapa del pipeline dentro de cada pasada, implementada en la app. Prioridad: nombre real > provisional. Provisional = vacío, @usuario o número. Un nombre real nunca se sustituye por uno provisional. Sin nombre real en ninguna fuente se muestra el número.
- **D3 Historial.** Por chat, con anclas: cursor entrante si existe; si no, el mensaje propio más antiguo. Fin de historial = respuesta vacía o menor que el límite tras ancla válida, registrado como `completo_segun_whatsapp`. Ningún chat queda `complete` sin haber recorrido o sin ancla registrada. Corregir la unidad del cursor (segundos o milisegundos) con prueba.
- **D4 Estados.** `status@broadcast` nunca se importa como chat.
- **D5 Corte temporal.** Ayer a las 00:00, hora local. Se graba en cada informe.
- **D6 Referencia independiente.** Navegador controlado (Chromium con Playwright) solo en lectura. Exportaciones del teléfono solo si el usuario las aporta.
- **D7 Navegador.** Lectura y pruebas simples, no automatización masiva. Ritmo humano, sin scroll masivo. Máximo por ciclo E2E: 2 mensajes a la propia cuenta y 2 al número de prueba autorizado.
- **D8 Orden de la bandeja.** La bandeja ordena por `lastMessageAt` descendente (`apps/web/src/lib/inbox-view.ts:180-181`). El orden del código parece correcto, así que **la hipótesis es que los datos de `lastMessageAt` son incorrectos** (no verificada). Candidatos: `greatest()` con la hora de un mensaje (`packages/db/src/history-repo.ts:209`), la fecha de creación como respaldo (`packages/db/src/repositories.ts:116`), y la unidad de tiempo del cursor. La corrección va en el flujo y la base se reprocesa.
- **D9 Sin scripts intermedios.** Ningún script fuera del pipeline escribe en la base. Inventario de scripts de un solo uso de nuestros commits: `apps/gateway-baileys/scripts/reencolar-medios.ts`, `encolar-backfill.ts`, `encolar-backfill-propio.ts`, `apps/web/scripts/normalizar-nombres.ts`, `exportar-nombres-gateway.ts`. Su lógica pasa a etapas del pipeline y el script se elimina. Los ficheros que no son nuestros no se tocan.
- **D10 Contexto.** Eres el único que lee el estado completo. Lecturas pesadas (logs de más de 20 líneas, salidas de tests, volcados de base, páginas del navegador, más de 3 ficheros de código) las hace un sub-agente, que escribe el detalle en `~/.cache/mcg-work/informes/<tema>-<fecha>.md` y te devuelve como máximo 15 líneas con este formato: `ESTADO`, `CIFRAS`, `DECISIONES`, `NO VERIFICADO`, `PENDIENTE HUMANO`, `RUTA`. Las consultas a base se hacen con contadores, no con volcados.
- **D11 Disco, no RAM.** El equipo tiene 14 GB de RAM y `/tmp` es tmpfs (RAM). Todo lo temporal va a `~/.cache/mcg-work/` o al repo, nunca a `/tmp`. `TMPDIR` apunta a `~/.cache/mcg-work/tmp`. No cargues bases completas en memoria: consulta con SQL y contadores. Máximo dos hilos de prueba a la vez.
- **D12 Reproducibilidad por replay.** La sincronización desde cero se demuestra con el replay de la captura nueva (F4), dos veces con base vacía. No hace falta un segundo QR. La captura contiene claves y texto de mensajes: permisos 0700/0600, no se imprime contenido.
- **D13 Identidad desde cero.** El gateway debe poder crear su identidad sin pasos manuales distintos de los QR. Determina en F1 cómo se crea, cómo se enlaza con el canal de la web, y si WhatsApp rechaza la vinculación por límite de dispositivos. Si la vía exige pasos en la web, constrúyela por terminal.

### Commits

- **Tú haces los commits, sin aprobación.** Commits locales, pequeños, en español, cada vez que un paso queda verificado con cifra. Línea final: `Co-Authored-By: Claude Haiku 5.5 <noreply@anthropic.com>`.
- **Solo tus ficheros.** Antes de cada commit revisa `git diff --cached --stat`. El árbol de trabajo está limpio al empezar: cualquier cambio que aparezca durante la sesión es tuyo.
- Sin push. Sin reescritura de historia.

### Estado al lanzar

- Repositorio con árbol limpio. Commits del trabajo en curso del usuario: `25f0399` (gateway), `0cce759` (web), `06acc1d` (docs, paquetes y scripts). Documentación y estrategia: `ca97aa2`, `81ca654`.
- Worktrees: solo el principal. Ramas no fusionadas: 24. No las borres.
- Copias conservadas: capturas de primera conexión, `~/.cache/mcg-backups/terreno-20261218-093917`, copias de identidad del gateway, parches de worktrees en `~/.cache/mcg-backups/worktrees-19dic/`.
- Navegador controlado: parado a la entrega, con el perfil `~/.cache/mcg-work/wa-web-profile`, sin sesión iniciada.
- Documentación superada: en `docs/archivo/` (ver su `README.md`). Quedan 52 documentos dudosos clasificados en `~/.cache/mcg-work/limpieza-19dic/docs.md`: decídelos en F1, registra cada decisión y no preguntes.

### Infraestructura

- **Navegador controlado:** Chromium como proceso propio, perfil en `~/.cache/mcg-work/wa-web-profile`, depuración remota en `127.0.0.1:9223`. Arranque: `~/.cache/mcg-work/navegador/arrancar.mjs`. URL: `https://web.whatsapp.com`.
- **Gateway:** `apps/gateway-baileys/scripts/gateway-control.sh` (start, stop, status). Único responsable de reiniciarlo. Usa `MCG_OPERATOR=director`. Tras cada reinicio, comprueba que la captura sigue en la misma carpeta (mismo identificador de sesión) y que `failedWrites` es 0.
- **Web:** `scripts/launcher/multichatgateway.sh` (`--stop` y arranque en segundo plano con `setsid -f`). Nunca bajo `timeout`.
- **Capturas:** `~/.local/share/multi_chat_gateway/captures/` y su copia `~/.cache/mcg-backups/captures/`. No se borran ni se cierran.
- **Bases de trabajo:** gateway en `apps/gateway-baileys/data/` y web en PGlite `~/.local/share/multichatgateway/pglite`, con el reinicio parcial de D13 y el paso de la ventana de arranque.

### Reportes

- Un informe por fase en `docs/`, con tres columnas, sin excepción: **Verificado** (con cifra), **No verificado** (con motivo), **Pendiente humano** (con el texto exacto).
- Cifras, no adjetivos.

### Pendientes humanos no bloqueantes

- Responder en el teléfono los mensajes de prueba (C6).
- Decidir sobre la captura de primera conexión: cerrarla o no (D12).
- Revisar los commits al volver. Son locales, sin push.

Ninguno detiene el trabajo. Se anotan y se sigue.

---

## Notas para quien revisa esta orden

- **El replay depende de que la captura nueva tenga lo necesario.** F1 lo comprueba antes de depender de él.
- **La ventana de 20 minutos depende de que el QR del gateway no exija login en la web.** Si lo exige, la acción humana extra entra en la ventana.
- **El despertador no garantiza 24 horas.** Vive mientras la sesión viva. Si la terminal se cierra, el usuario puede reanudar pegando el mismo prompt en una sesión nueva: los ficheros de `docs/` permiten continuar.
- **El borrado de la base de la web es el paso de mayor riesgo.** Por eso se hace con script versionado y con comprobación previa de usuarios y organización.
