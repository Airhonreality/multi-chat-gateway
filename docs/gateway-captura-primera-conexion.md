# Captura cruda de la primera conexión del gateway

## Por qué existe

Una sesión de WhatsApp ya vinculada no reenvía el historial. Lo que llega durante el primer vínculo y la sincronización
posterior es la única fuente del historial de ese vínculo. La captura guarda cada evento crudo del socket de Baileys
antes de que nada lo consolide, para poder reprocesarlo más tarde sin depender de WhatsApp.

## Qué graba

- Cada evento que emite el socket (`sock.ev.emit`), sin filtrar por nombre. La suscripción es genérica: también captura
  nombres nuevos de Baileys y los 34 de `BaileysEventMap` de la versión instalada (7.1.1).
- Orden de emisión, con número de secuencia monotónico (`seq`), marca de tiempo ISO, nombre del evento y carga.
- La carga se serializa con `BufferJSON` de Baileys para Buffers y Uint8Array. Los bigint, los números no finitos y los
  `Error` (p. ej. el de `messages.media-update`) tienen marcadores propios. Un Uint8Array vuelve como Buffer con los
  mismos bytes. Un payload no serializable (referencia circular) se guarda con `payloadError`.

**Contenido sensible.** La captura incluye `creds.update` (claves privadas de la sesión) y el contenido de los mensajes.
Por eso el directorio se crea con 0700 y el fichero con 0600. La copia fría queda con ficheros 0444 y carpeta 0555.

## Dónde

- Captura en curso: `$MCG_CAPTURE_DIR/<AAAA-MM-DD>-primera-conexion/`. Por defecto
  `~/.local/share/multi_chat_gateway/captures/`. Fuera del repo y fuera de /tmp.
- Copia final (solo al cerrar por petición): `$MCG_CAPTURE_COLD_DIR/<mismo nombre>/`. Por defecto
  `~/.cache/mcg-backups/captures/`.
- Checkpoints (copia fría incremental mientras la captura está en curso):
  `$MCG_CAPTURE_COLD_DIR/<mismo nombre>.checkpoints/`.
- Contenido de la captura: `eventos.jsonl` (una línea JSON por evento) y `manifest.json`.
- Si `MCG_CAPTURE_DIR` cae dentro de un repo git, el gateway solo graba si `git check-ignore` confirma que la carpeta
  está ignorada. Si no, no graba y lo registra como error.

`manifest.json`: `sessionId`, `status` (`in_progress` | `complete`), `startedAt`, `endedAt`, `closedBy` (operador que
cerró con `capture-close`, o null), `updatedAt`, `totalRecords`, `lastSeq`, `countsByEvent`, `bytes`, `sha256` (del
fichero de eventos tal como está en disco) y `failedWrites` (registros que no se pudieron escribir; cada uno deja un
hueco en `seq`). Se actualiza cada 2 s con cambios y al cerrar.

## Criterio de activación y de cierre

1. **Empieza** cuando el socket se abre con la sesión sin vincular (`creds.me` ausente, el mismo criterio que usa
   Baileys para decidir entre QR y login). Es antes de que aparezca el QR.
2. **Sigue** durante el vínculo y la sincronización posterior, que es la que trae el historial.
3. **Nunca se completa sola.** Mientras el proceso vive, el silencio no cierra nada, por largo que sea. Ya no existe
   `MCG_CAPTURE_QUIET_MS`.
4. **Se cierra solo por petición explícita:** `gateway-control.sh capture-close` (ver abajo). El cierre sella el
   manifiesto como `complete` con `closedBy` = operador, y hace la copia final en frío, verificada.
5. **Apagado limpio** (SIGTERM, `stop`, `restart`, `takeover`): se copia el tramo pendiente en un checkpoint y se
   cierra el fichero, pero la captura queda `in_progress`. No se completa: si lo hiciera, un arranque posterior con la
   sesión ya vinculada no podría retomarla y se perdería el historial que llega después del vínculo.
6. **Reinicios.** Si el proceso se reinicia en medio, la captura en curso se reanuda en la misma carpeta (modo append).
   Se detecta por `sessionId` y `status: in_progress`, aunque la sesión ya esté vinculada. Una línea final incompleta
   por un corte se descarta y la secuencia continúa.
7. **Una sesión vinculada sin captura en curso no graba nada.** El uso normal del gateway no genera ficheros.
8. **Reconexiones.** Cada socket nuevo sigue en la misma captura.
9. **Nombres ocupados.** Si ya existe una captura del mismo día, la nueva usa `-2`, `-3`… y no toca la anterior.

Un fallo de la captura se registra en el log del gateway (`raw_capture.*`) y nunca tumba el proceso.

## Checkpoints

Mientras la captura está en curso se copia en frío el tramo nuevo, para que un corte del proceso o de la máquina no deje
la captura sin copia. Hay un checkpoint cada **5 minutos** o cada **500 eventos**, lo que ocurra antes. Cada checkpoint:

- Espera a que se escriban los eventos encolados y toma una foto consistente (bytes, última secuencia y sha256 del
  prefijo escrito), forzando el fsync.
- Comprueba el prefijo contra el disco (sha256 del fichero hasta esos bytes). Si no coincide, no escribe nada.
- Escribe `NNNN.jsonl` (el tramo `[fromBytes, toBytes)` del fichero de eventos) y, al final, `NNNN.json` con
  `fromBytes`, `toBytes`, `fromSeq`, `toSeq`, `records`, `segmentSha256`, `prefixSha256` y `captureName`. El `.json` es la
  marca de checkpoint completo.
- Nunca sobrescribe: el índice siguiente sale del contenido de la carpeta. Todos los ficheros quedan en 0444.
- Si no hay eventos nuevos desde el último checkpoint, no escribe nada.

El último checkpoint de la carpeta fría indica hasta dónde está copiado. Al reanudar, la captura parte de ese punto y
comprueba que la local tiene al menos esos registros; si no, falla con `captura_corrupta` y no sigue.

## Cierre explícito: `capture-close`

```
apps/gateway-baileys/scripts/gateway-control.sh capture-close     # con MCG_OPERATOR=<quien>
```

El script exige `MCG_OPERATOR` y el gateway en marcha (lock tomado). Escribe una petición en
`$MCG_CAPTURE_DIR/cierre.solicitud.json` con un id único. El gateway la atiende cada segundo (`RawCaptureSession`),
sella la captura con el operador y hace la copia final. Escribe la respuesta en `cierre.resultado.json` con el mismo id,
y el script la imprime. Todo queda en `gateway-control.log` (`accion=capture-close operador=... resultado=...`).

Salidas: `sellada` (código 0), `sin_captura` (no hay captura en curso), `ya_sellada`, `error` o sin respuesta en
`MCG_CAPTURE_CLOSE_TIMEOUT` segundos (código 1). Si el gateway no está en marcha, se rechaza sin esperar.

Limitación: el cierre requiere el gateway vivo. Sellar una captura con el gateway parado no está implementado; ese caso
queda con la captura `in_progress` y sus checkpoints.

## Cambio de proceso: `takeover`

`takeover` toma el control de un gateway y lo vuelve a arrancar bajo lock, sin dejar dos gateways. Hay dos casos, y
se elige según si el lock está tomado:

```
gateway-control.sh takeover <pid>     # con MCG_OPERATOR=<quien>
```

**Gateway gestionado (lock tomado).** El pid del pidfile es la cabeza del grupo de procesos (lo crea `setsid`). El node
real cuelga de un envoltorio `pnpm` dentro de ese mismo grupo. Por eso:

1. Comprueba que el pid pasado está en el grupo del gateway (su pgid es el pid del pidfile). Si no, no toca nada.
2. Manda **SIGTERM al grupo entero** (`kill -- -<pid del gateway>`). El gateway hace su apagado limpio y la captura se
   cierra (checkpoint, sin completar).
3. Espera a que se libere el lock, como máximo `MCG_TAKEOVER_TIMEOUT` segundos (por defecto 30).
4. Solo entonces ejecuta `start`, bajo lock.

**Gateway legado (sin lock, lanzado fuera de este script, p. ej. por la app web antigua).**

1. Comprueba que el pid existe, que su directorio de trabajo es `<repo>/apps/gateway-baileys` y que su línea de comando
   es la del gateway (`node ... src/index.ts`). Si algo no cuadra, no toca el proceso.
2. Manda **SIGTERM solo a ese pid**. El gateway hace su apagado limpio y la captura se cierra.
3. Espera a que salga, como máximo `MCG_TAKEOVER_TIMEOUT` segundos.
4. Solo entonces ejecuta `start`, bajo lock.

En ambos casos, si el proceso no sale a tiempo, `takeover` se detiene: no manda SIGKILL y no arranca otro.

Probado con procesos de prueba: un grupo con hijo (gestionado) y un proceso con la misma línea de comando y directorio
que el gateway (legado). No se ha ejecutado contra ningún gateway real.

## Copia fría

Las copias (final y checkpoints) nunca sobrescriben. Verifican el sha256 contra el original y el manifiesto antes de dar
la copia por buena. Si no coincide, la copia final borra solo lo que acaba de crear. La final solo se hace de una captura
sellada; los checkpoints se verifican con el prefijo del disco.

## Cómo recuperar el fixture

1. Localiza la carpeta: `ls -d ~/.local/share/multi_chat_gateway/captures/*-primera-conexion*`.
2. Comprueba la integridad: `sha256sum eventos.jsonl` debe coincidir con `sha256` de `manifest.json`.
3. Para reprocesar, lee el JSONL línea a línea. Usa `decodeRecordLine` de `apps/gateway-baileys/src/raw-capture.ts`
   para restaurar Buffers.
4. Si la captura no está sellada, usa los checkpoints de `~/.cache/mcg-backups/captures/<nombre>.checkpoints/`: los
   `NNNN.jsonl` concatenados en orden son el fichero de eventos hasta el último `toBytes`. Cada `NNNN.json` trae el
   `segmentSha256` para verificarlo.
5. Si hace falta, usa la copia fría de la misma fecha (solo lectura) como fuente.

## Activación en el gateway

`apps/gateway-baileys/src/index.ts` crea `RawCaptureSession` y la engancha a cada socket con
`client.handlers.onSocket`. Al apagar, `rawCapture.close()` hace el checkpoint pendiente y deja la captura en curso.
El hook se llama desde `BaileysClient.openSocket` (`src/socket.ts`) y cualquier fallo en él se registra sin impedir abrir
el socket.

## Arranque único: `scripts/gateway-control.sh`

El script es el dueño del arranque. Subcomandos:

- `start` y `restart` exigen `MCG_OPERATOR` (quién lo arranca). Se registra en `gateway-control.log` con la hora.
- `run` es el proceso en primer plano que toma el lock, escribe el pid y manda la salida a `gateway.log`.
  `start` lo lanza con `setsid`. La app web debería llamarlo directamente (ver límites).
- `stop` manda SIGTERM al grupo de procesos y espera a que el lock quede libre. No mata nada si el lock no está tomado.
- `status` informa de si está en marcha y avisa de procesos `src/index.ts` que no tienen lock.
- `capture-close` sella la captura en curso con el operador (ver arriba).
- `takeover <pid>` toma el control de un gateway: con lock, señaliza su grupo de procesos; sin lock (legado), solo ese pid (ver arriba).

Variables: `MCG_RUN_DIR` (lock y pidfile, por defecto `~/.cache/mcg-run`), `MCG_STATE_DIR` (logs, por defecto
`~/.local/state/multichatgateway`), `MCG_GATEWAY_START_CMD` (comando; por defecto
`pnpm --filter gateway-baileys exec tsx src/index.ts`, el mismo que usa hoy la app web), `MCG_CAPTURE_DIR` (raíz de
capturas; debe ser la del gateway), `MCG_CAPTURE_CLOSE_TIMEOUT` (60 s) y `MCG_TAKEOVER_TIMEOUT` (30 s).

Arranque de prueba sin tocar el gateway real: `MCG_GATEWAY_START_CMD="exec sleep 300" MCG_RUN_DIR=... MCG_STATE_DIR=...`.
Las pruebas en `test/gateway-control.test.ts` hacen exactamente eso.

## Pruebas

- `test/raw-capture.test.ts`: round-trip de BufferJSON, orden y conteos con un EventEmitter, error de escritura sin
  excepción, reanudación con y sin línea parcial, copia fría (sha256, solo lectura, no sobrescribe, no copia en curso),
  foto del prefijo, cierre con operador, y checkpoints (sha256 correcto, 0444, nunca sobrescribe, último checkpoint).
- `test/raw-capture-session.test.ts`: activación, vínculo sin cierre por silencio, cierre explícito (directo y por
  petición en disco), checkpoints por número de eventos y por tiempo, reinicios, reconexión, nombres ocupados, fallo sin
  tumbar el proceso, repo sin `.gitignore`, y los 34 eventos de `BaileysEventMap` más uno desconocido.
- `test/gateway-control.test.ts`: MCG_OPERATOR obligatoria, lock frente a dos arranques simultáneos, lock externo,
  stop/restart con operador registrado, pidfile ajeno no se mata, guarda frente a procesos sin lock, desacople del
  proceso que lanza, takeover (rechaza procesos ajenos, espera y arranca, no fuerza) y capture-close (end-to-end contra
  una sesión real: sella con operador y copia fría; sin captura; sin respuesta).

## Límites conocidos

- Un proceso del gateway que ya estaba en marcha antes de instalar esto no tiene captura ni lock. Para que la captura y
  el lock tengan efecto hay que pasarlo a control con `takeover <pid>` (o reiniciarlo por `gateway-control.sh`).
- La app web (`apps/web/src/app/canales/gateway-arranque.ts` y `gateway-proceso.ts`) y `scripts/launcher/reiniciar-whatsapp.ts`
  todavía lanzan `pnpm` directamente. Pendiente: que llamen a `scripts/gateway-control.sh start` con `MCG_OPERATOR`.
  Esos ficheros de la web están sin trackear y tienen trabajo ajeno, así que no se han tocado.
- `capture-close` requiere el gateway en marcha. No hay sellado offline.
- Cada checkpoint comprueba el prefijo completo contra el disco, así que su coste crece con el tamaño de la captura.
- La captura contiene material sensible. No la subas a ningún sitio compartido.
