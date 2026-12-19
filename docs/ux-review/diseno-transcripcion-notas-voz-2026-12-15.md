# Transcripción de notas de voz (diseño y estado) · 2026-12-15

## Problema

Las notas de voz llegan como audio. La exportación deja vacío el campo `transcripcion`, y un agente de IA no puede leerlas. Este documento describe la transcripción automática: qué se guarda, cómo se reintenta y cómo se verifica.

## Decisiones

1. **Estado dentro del mensaje, sin migración.** El estado vive en `messages.content.media.transcription` (jsonb). El contrato `HistoryMedia` admite el campo como opcional y `VoiceNoteTranscription` (en `packages/contracts/src/transcription.ts`) lo valida. El gateway no lo envía: solo lo escribe el núcleo.
2. **Forma del estado:** `status` (`pendiente` | `transcrita` | `fallida`), `text`, `model`, `attempts`, `lastError`, `nextAttemptAt`, `transcribedAt`. Sin campo = nunca intentada.
3. **Reintentos:** un intento inicial y tres reintentos con esperas de 1, 5 y 30 minutos. Tras el último fallo, `fallida` (terminal). Política pura en `packages/core/src/transcription/policy.ts`.
4. **Puerto del motor:** `Transcriber` en core. Implementación `createWhisperxCliTranscriber` (`whisperx-cli.ts`): `execFile` con argumentos separados (sin shell), audio en un directorio temporal que se borra siempre, tiempo límite por nota. Lee el campo `transcript` del envelope y trata `exit_code` distinto de 0 como fallo, aunque el CLI marque `status: "ok"`.
5. **Servicio y trabajador:** `transcribeVoiceNote` (servicio) y `runTranscriptionTick` / `startTranscriptionWorker` (cola). Concurrencia 1: una nota cada vez, sin solapamiento entre pasadas. Sin pendientes espera `VOICE_TRANSCRIPTION_INTERVAL_MS` (60 s por defecto).
6. **Origen:** el trabajador toma notas de cualquier origen (`origin` = historial o tiempo real). La consulta (`packages/db/src/voice-note-queue.ts`) busca `voiceNote = true` con `objectKey` y sin transcripción, o con un `pendiente` vencido.
7. **Exportación:** `transcripcion` = texto si está transcrita; si no, `[transcripción pendiente]`, `[transcripción fallida]`, `[audio no disponible]` (audio nunca descargado) o `[sin voz reconocible]` (transcrita en silencio). Nunca se inventa texto.
8. **Ediciones:** si llega una edición del mismo audio (misma `objectKey`), la transcripción ya hecha se conserva (`carryTranscription`).

## Tiempo real

Un mensaje entrante con medio no se envía como texto: `captureRealtime` lo encola en el mismo pipeline que el historial (`enqueueMessage`, `origin: realtime`). Ahí se descarga, se sube al almacenamiento y se guarda con `objectKey`. Por tanto el trabajador cubre también las notas en directo sin cambios en el gateway. Requisito: que el gateway tenga `GATEWAY_HISTORY_SYNC` distinto de `false`, porque sin él no se captura nada.

Pendiente fuera de alcance: que la IA espere la transcripción antes de responder. El texto queda guardado en el mensaje; el disparo de la IA no lo lee todavía.

## Activación

Desactivada por defecto. Variables (apps/web):

- `VOICE_TRANSCRIPTION=whisperx`
- `WHISPERX_PYTHON`: intérprete del entorno del CLI.
- `WHISPERX_CLI`: ruta a `whisperx_transcriber_cli.py`.
- `WHISPERX_BIN` (opcional): binario whisperx si no está en PATH.
- `WHISPERX_MODEL` (`small`), `WHISPERX_LANGUAGE` (`es`), `WHISPERX_TIMEOUT_MS` (600000), `VOICE_TRANSCRIPTION_INTERVAL_MS` (60000).

Cableado: `apps/web/src/lib/transcription/voice-note-worker.ts`, llamado desde `apps/web/src/lib/runtime.ts`. Un solo proceso ejecuta el trabajador (guarda global).

## Pruebas

- `packages/core/test/transcription.test.ts`: política de reintentos (1/5/30 min, fallida tras 4 intentos), servicio con motor falso, cola y trabajador (orden de reintentos, concurrencia 1, origen indiferente), adaptador CLI con `execFile` inyectado (sin shell, limpieza de temporales, timeout, `exit_code`), conservación al editar.
- `packages/core/test/export-conversations.test.ts`: estados de la exportación.
- `packages/db/test/voice-note-queue.test.ts`: consulta y escritura sobre PGlite; no escribe en otra organización.
- `apps/web/src/app/api/export/conversations/route.test.ts`: expectativas actualizadas al placeholder.

## Verificación real

Estado en la fecha de este documento:

- Motor: la prueba de humo pasa (`--smoke-test`).
- Transcripción real de un audio guardado: **no verificada**. El motor falla con `NameError: name 'torch' is not defined` dentro de transformers 5.27.1. whisperx necesita la rama 4.x de transformers. El adaptador registra el fallo como `pendiente` con reintento (código de salida 1), que es el comportamiento esperado.
- Notas de voz en la base: 150, todas de una organización, ninguna con su audio en el almacenamiento local. El almacenamiento local tiene 34 audios Ogg de otra organización, sin referencia en la base; se usó uno de ellos como prueba.

## Límites conocidos

- La consulta filtra `content` sin índice parcial. Con mucho volumen conviene un índice expresivo o una columna de estado (migración futura).
- Un solo proceso ejecuta el trabajador. Con varios procesos harían falta bloqueos (`FOR UPDATE SKIP LOCKED`), como en el relay del outbox.
- La transcripción es de calidad variable para acentos y ruido; el texto se muestra como referencia, no como verdad.
