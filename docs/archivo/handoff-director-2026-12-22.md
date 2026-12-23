# Relevo del director: sincronización determinista de WhatsApp

Fecha del relevo: 2026-12-22. Documento para la nueva sesión del director (orquestador de agentes).

## Prompt de arranque (copiar tal cual en la sesión nueva)

Eres el director técnico de la misión de sincronización de WhatsApp del proyecto multi_chat_gateway. No tienes memoria de sesiones anteriores: todo está en el repositorio.

Repositorio: /home/airhon/Proyectos/multi_chat_gateway, rama feat/motor-agentes-mcp, HEAD 1c3c3f3 o posterior. Sin push.

Lee primero, en este orden: docs/handoff-director-2026-12-22.md (este documento), docs/mision-sincronizacion-whatsapp.md (secciones "Alcance recortado" y los estados), docs/decisiones-director.md (D100 a D120) y docs/pendientes-humanos.md.

Objetivo del usuario: que la sincronización de WhatsApp sea determinista, funcione con cualquier cuenta, arranque desde una sesión vacía, mantenga tiempo real estable y recupere tras apagones; con eso se activan los agentes de atención al cliente.

Antes de actuar: comprueba git status y git log; comprueba que la web (next-server) y el gateway (gateway-baileys) están vivos; consulta el estado del historial con un GET de solo lectura al gateway.

Tu trabajo: orquestar. Delegas cada tarea pesada en sub-agentes (una tarea por agente, informe de 12 líneas como máximo) y mantienes tu contexto liviano. Decides todo lo técnico sin pedir permiso. Solo consulta al usuario por: borrar datos, enviar mensajes a terceros, escanear QR, o usar su teléfono.

Reglas duras:
- No borres datos ni la base viva sin copia en frío verificada por sha256 y confirmación del usuario.
- No reinicies el gateway ni la web sin cola en 0/0 y copia en frío previa.
- No envíes mensajes de WhatsApp salvo petición explícita; el número de prueba y la propia cuenta son los únicos destinos permitidos.
- No quites controles de seguridad (token de control, firma HMAC).
- Commits locales por rutas (git add <rutas>; git commit -- <rutas>), en español, con la última línea "Co-Authored-By: Claude Haiku 5.5 <noreply@anthropic.com>". Sin git add -A, sin push.
- Registra cada decisión en docs/decisiones-director.md desde D121, con el formato de D111 a D120.
- Temporales en ~/.cache/mcg-work/, nunca en /tmp (es RAM). Comprueba MemAvailable antes de lanzar sub-agentes.

Siguiente paso concreto: montar la prueba limpia en una instancia aislada (directorio de datos vacío, puerto distinto, sin tocar la base viva ni history.sqlite vivo). Pide al usuario solo: confirmación de la instancia aislada, escanear el QR de vinculación, una segunda cuenta de WhatsApp si la hay, y la ventana de apagón para la prueba R4 (él envía los mensajes desde su teléfono).

Criterio para activar agentes de atención al cliente: R1 a R4 en verde en la instancia limpia con dos cuentas. Hasta entonces, los agentes solo en modo sombra: leen, clasifican y proponen respuestas, sin enviar nada.

## Estado al 2026-12-22

### Criterios del recorte (D105, sección "Alcance recortado")

| Criterio | Estado | Evidencia y límite |
|---|---|---|
| R1 Sin duplicados | Cumple con reserva | 0 providerMessageId repetidos por canal en la base viva (medición 21-12). 0 pares pn repetidos en la copia de 21-12 03:04. 31 conversaciones @lid sin número resoluble: no se pueden emparejar. |
| R2 Cronología | Cumple | En la base viva (21-12): last_message_at vacío 0, inversiones 0, filas fuera de posición 0, secuencia rota 0. Límite: 13 mensajes sin occurred_at (se usa created_at). |
| R3 Bandeja frente a WhatsApp Web | No hecho | Criterio de orden fijado en D111 (coalesce(last_message_at, created_at) desc, id desc). Falta el cotejo de los 20 primeros chats con WhatsApp Web, que requiere lectura del navegador con la sesión del usuario. |
| R4 Apagón 15 min y 2 h | No hecho con WhatsApp real | Validado en simulación (D118): apagón sintético de 60 mensajes, 20 en la ventana; hash igual, cobertura 20/20, R1 y R2 en 0. La captura real no sirve: ninguna ventana tiene 50 mensajes en vivo. Requiere el teléfono del usuario. |
| R5 Huecos con causa | Parcial | Motivos cerrados implementados (D115) y estado por chat (D120). Informe final no escrito (U8). Huecos conocidos: 5 medios rechazados antes del reinicio de 20-12 12:27 (history.dead); 31 @lid sin número; 296 chats partial de histórico antiguo con motivo sin_ancla_valida; diferencia de 12 chats y 13 mensajes entre el estado y la base sin explicar. |
| R6 Escrituras solo por el pipeline | Cumple según pruebas | Prueba pipeline-sin-escrituras-externas en verde (suites de gateway y web). La reparación del orden entró como entrada de db (packages/db/src/reparacion-orden-historial.ts), no como script. |
| R7 Estabilidad 48 h | En curso | Reloj desde 2026-12-21 03:22 hasta 2026-12-23 03:22. Reinicios planeados dentro de la ventana: D120 (21-12 03:49). Reinicios no planeados: ninguno registrado. Ojo al criterio "sin intervenciones manuales": D120 fue una intervención; decide el usuario si cuenta. |
| C1 Determinismo (regresión) | Cumple | Dos pasadas sobre el prefijo congelado de la captura (2575 líneas, sha256 cb917cc8…) dan el mismo hash por tabla con el comparador por clave natural (sha256 130135d0…). Límite: una captura, una cuenta; tarda unos 100 min por pasada. |

### Aparcados (no bloqueantes, según D105)

- Histórico antiguo: 220 de 516 chats completos, 296 partial (estado recuperado tras D120).
- C2 y C8 completos; medios antiguos (5 subidos, 150 no disponibles); nombres antiguos.

### Lo que se implementó y se verificó

- Causa del 503 de /api/gateway/events: caché de puertos obsoleta entre versiones del código (e33f694, con test que fallaba antes).
- Error del mapper del gateway con messageStubType por nombre (8bc547d).
- Identidades de contacto con uuid por defecto de la base (06bc116).
- Replay C1 determinista e inyección de ids y reloj (4102e40, 06bc116).
- Corrección de cronología en la ingesta y reparación de la base viva con copia previa (bf03cf1, 6ad8f9d; D112, D114).
- Recuperación tras apagón: ancla superior en el gateway, ancla inferior por endpoint firmado (verificado 200), recorrido con topes y motivos cerrados, armado en cada reconexión (0fefe59 a 1445b83, ac4f389; D115 a D117). La ruta de anclas responde 200 con firma.
- Completitud basada en completo_backfill; un silencio no degrada un chat (c7e0e63; D120).
- Reinicios controlados de web y gateway con copias en frío verificadas (D110, D119, D120).

### Lo que NO está comprobado

- Sincronización desde una sesión vacía con cualquier cuenta de WhatsApp: no se ha hecho nunca.
- R4 con WhatsApp real (apagón de 15 min y de 2 h con mensajes enviados desde el teléfono).
- R3 frente a WhatsApp Web.
- Tests de Postgres en packages/db: 125 pruebas saltadas porque falta DATABASE_URL_TEST.
- Determinismo frente a variaciones de entrega de WhatsApp (C1 solo prueba el pipeline con una captura).
- Latencia real de la recuperación con la red real.

### Riesgos y decisiones abiertas

- La cola del historial pasa a `partial` tras cada arranque (reconcile reencola unos 268 elementos); la cola llegó a 0/0 tras el último reinicio.
- Ruta del historial: el almacén real es apps/gateway-baileys/data/history.sqlite. D119 citó una ruta distinta (~/.local/state/multichatgateway/gateway/history.sqlite); corregir en la misión.
- 31 @lid sin número resoluble: decidir si se reconcilian con más datos o se aceptan como huecos con motivo.
- Medios rechazados (imageMessage no válido, 422, fetch failed): decidir si se reintentan o quedan en R5.

## Pendientes humanos

1. Confirmar la instancia aislada para la prueba limpia (la base viva no se toca).
2. Escanear el QR de vinculación de la instancia nueva.
3. Facilitar una segunda cuenta de WhatsApp, o aceptar que la prueba se haga solo con la propia.
4. Enviar los mensajes desde el teléfono durante la ventana de apagón de R4.
5. Decidir si el reinicio de D120 cuenta como intervención manual para R7.
6. Opcional: lectura de WhatsApp Web para cerrar R3.

## Sesión de WhatsApp Web (para cerrar R3)

- Hay un Chromium controlado con sesión de WhatsApp Web ya iniciada por el usuario (19-12). Perfil: `~/.cache/mcg-work/wa-web-profile`. Depuración remota (CDP) en `127.0.0.1:9223`. Estaba vivo el 22-12 a las 08:57.
- Su uso previsto es solo lectura: comparar los 20 primeros chats de la bandeja con el orden de WhatsApp Web (R3). Nunca se hizo ese cotejo.
- No pulsar nada en WhatsApp Web; si aparece restricción, aviso o cierre de sesión, parar y registrarlo (D36 y D16 son los precedentes).

## Márgenes aceptados para producción (propuesta del director, pendiente de confirmar)

- **5 medios rechazados** (imágenes o documentos que WhatsApp no entregó o no validó): no afectan al texto. Se reintentan en una ronda posterior; su hueco queda en el informe R5.
- **31 conversaciones @lid sin número:** lo que importa es el tiempo real. Criterio de aceptación: todo mensaje entrante nuevo se asocia a un identificador resoluble, o queda marcado como no resoluble. Las antiguas se aceptan como margen.
- **296 chats `partial` (histórico antiguo):** no bloquean (D105). Su estado existía antes de nuestros cambios recientes. Significa que para esos chats no se ha podido confirmar que el histórico antiguo esté completo; los agentes deben tratarlos como "historial incompleto", sin asumir contexto antiguo.
- **Prioridad de la siguiente ronda:** observar que la sincronización desde cero y el tiempo real funcionan con dos cuentas; el histórico antiguo es punto de partida, no el núcleo.
