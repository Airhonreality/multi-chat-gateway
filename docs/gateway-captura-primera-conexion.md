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
- Copia fría: `$MCG_CAPTURE_COLD_DIR/<mismo nombre>/`. Por defecto `~/.cache/mcg-backups/captures/`.
- Contenido de cada carpeta: `eventos.jsonl` (una línea JSON por evento) y `manifest.json`.
- Si `MCG_CAPTURE_DIR` cae dentro de un repo git, el gateway solo graba si `git check-ignore` confirma que la carpeta
  está ignorada. Si no, no graba y lo registra como error.

`manifest.json`: `sessionId`, `status` (`in_progress` | `complete`), `startedAt`, `endedAt`, `updatedAt`,
`totalRecords`, `lastSeq`, `countsByEvent`, `bytes`, `sha256` (del fichero de eventos tal como está en disco) y
`failedWrites` (registros que no se pudieron escribir; cada uno deja un hueco en `seq`). Se actualiza cada 2 s con
cambios y al cerrar.

## Criterio de activación

1. **Empieza** cuando el socket se abre con la sesión sin vincular (`creds.me` ausente, el mismo criterio que usa
   Baileys para decidir entre QR y login). Es antes de que aparezca el QR.
2. **Sigue** durante el vínculo y la sincronización posterior, que es la que trae el historial.
3. **Se completa** cuando la sesión está vinculada y no llega ningún evento durante `MCG_CAPTURE_QUIET_MS`
   (por defecto 600000 ms, 10 min). Entonces escribe el manifiesto final y hace la copia fría.
4. **Reinicios.** Si el proceso se reinicia en medio, la captura en curso se reanuda en la misma carpeta (modo append).
   Se detecta por `sessionId` y `status: in_progress`, así que no se crea otra. Una línea final incompleta por un corte
   se descarta y la secuencia continúa.
5. **Una sesión vinculada sin captura en curso no graba nada.** El uso normal del gateway no genera ficheros.
6. **Reconexiones.** Cada socket nuevo sigue en la misma captura.
7. **Nombres ocupados.** Si ya existe una captura del mismo día, la nueva usa `-2`, `-3`… y no toca la anterior.

Un fallo de la captura se registra en el log del gateway (`raw_capture.*`) y nunca tumba el proceso.

## Copia fría

Solo se copia una captura `complete`. La copia nunca sobrescribe: si el destino existe, falla con `destino_existe` y no
lo toca. Después de copiar verifica el sha256 de cada fichero contra el original y contra el manifiesto. Si no coincide,
borra solo la copia que acaba de crear.

## Cómo recuperar el fixture

1. Localiza la carpeta: `ls -d ~/.local/share/multi_chat_gateway/captures/*-primera-conexion*`.
2. Comprueba la integridad: `sha256sum eventos.jsonl` debe coincidir con `sha256` de `manifest.json`.
3. Para reprocesar, lee el JSONL línea a línea. Usa `decodeRecordLine` de `apps/gateway-baileys/src/raw-capture.ts`
   para restaurar Buffers.
4. Si hace falta, usa la copia fría de la misma fecha (solo lectura) como fuente.

## Activación en el gateway

`apps/gateway-baileys/src/index.ts` crea `RawCaptureSession` y la engancha a cada socket con
`client.handlers.onSocket`. Al apagar, `rawCapture.close()` deja la captura en curso para reanudarla. El hook se llama
desde `BaileysClient.openSocket` (`src/socket.ts`) y cualquier fallo en él se registra sin impedir abrir el socket.

## Arranque único: `scripts/gateway-control.sh`

El script es el dueño del arranque. Subcomandos:

- `start` y `restart` exigen `MCG_OPERATOR` (quién lo arranca). Se registra en `gateway-control.log` con la hora.
- `run` es el proceso en primer plano que toma el lock, escribe el pid y manda la salida a `gateway.log`.
  `start` lo lanza con `setsid`. La app web debería llamarlo directamente (ver abajo).
- `stop` manda SIGTERM al grupo de procesos y espera a que el lock quede libre. No mata nada si el lock no está tomado.
- `status` informa de si está en marcha y avisa de procesos `src/index.ts` que no tienen lock.

Variables: `MCG_RUN_DIR` (lock y pidfile, por defecto `~/.cache/mcg-run`), `MCG_STATE_DIR` (logs, por defecto
`~/.local/state/multichatgateway`), `MCG_GATEWAY_START_CMD` (comando; por defecto
`pnpm --filter gateway-baileys exec tsx src/index.ts`, el mismo que usa hoy la app web).

Arranque de prueba sin tocar el gateway real: `MCG_GATEWAY_START_CMD="exec sleep 300" MCG_RUN_DIR=... MCG_STATE_DIR=...`.
Las pruebas en `test/gateway-control.test.ts` hacen exactamente eso.

## Pruebas

- `test/raw-capture.test.ts`: round-trip de BufferJSON, orden y conteos con un EventEmitter, error de escritura sin
  excepción, reanudación con y sin línea parcial, copia fría (sha256, solo lectura, no sobrescribe, no copia en curso).
- `test/raw-capture-session.test.ts`: activación, vínculo y silencio, reinicios, reconexión, nombres ocupados, fallo sin
  tumbar el proceso, repo sin `.gitignore`, y los 34 eventos de `BaileysEventMap` más uno desconocido.
- `test/gateway-control.test.ts`: MCG_OPERATOR obligatoria, lock frente a dos arranques simultáneos, lock externo,
  stop/restart con operador registrado, pidfile ajeno no se mata.

## Límites conocidos

- Un proceso del gateway que ya estaba en marcha antes de instalar esto no tiene captura ni lock. Hace falta reiniciarlo
  por `scripts/gateway-control.sh` para que la captura y el lock tengan efecto.
- La app web (`apps/web/src/app/canales/gateway-arranque.ts` y `gateway-proceso.ts`) y `scripts/launcher/reiniciar-whatsapp.ts` todavía lanzan `pnpm` directamente. Pendiente: que llamen a `scripts/gateway-control.sh run` con `MCG_OPERATOR`. Esos dos ficheros de la web están sin trackear y tienen trabajo ajeno, así que no se han tocado.
- La copia fría no se reintenta si el proceso muere entre completar la captura y copiarla. La captura local queda
  completa; la copia hay que hacerla a mano con `copiaFria`.
- La captura contiene material sensible. No la subas a ningún sitio compartido.
