# Misión nocturna: multi chat gateway, WhatsApp 100 % funcional (2026-12-15)

Dirección: Claude (director). Ejecución: sub agentes. Autorización del usuario: total para pruebas con el número 3000000001 y trabajo local (código, tests, copias, reinicios verificados). Sin límite de tiempo: se continúa hasta cumplir todos los criterios de aceptación.

## Criterios de aceptación (todos deben cumplirse)

1. **Gateway estable:** conectado, sin paradas no pedidas durante 2 horas seguidas, con el log como prueba (`connected:true` en el heartbeat, cero `shutdown_requested` sin origen).
2. **Historial ordenado:** los chats más recientes se importan primero; un chat con historial en el teléfono llega completo o con causa registrada.
3. **Una sola identidad por contacto:** un número tiene una conversación en la bandeja, con mensajes nuevos y antiguos juntos. Sin duplicados `@lid` abiertos.
4. **Bandeja coherente:** hora en la zona del usuario, vista previa y última fecha correctas, nombre del contacto conservado.
5. **Medios:** la subida no falla por `fetch failed` sin tiempo límite; los fallos quedan con causa y reintento.
6. **Descifrado:** los mensajes que no se descifran se registran con causa y se intenta recuperarlos desde el teléfono cuando sea posible.
7. **Pruebas verdes:** web, core, db (las omitidas por Postgres se anotan) y gateway; typecheck limpio.
8. **Evidencia:** cada punto con cifras del log o de la base, en `docs/ux-review/experimentos/`.

## Reglas (no negociables)

- No enviar mensajes a ningún número salvo 3000000001.
- No borrar datos del usuario (sesiones, `history.sqlite`, `.pglite-data`) sin copia previa verificada.
- No hacer commit ni push sin pedirlo al usuario.
- No publicar nada en la comunidad de Baileys sin confirmación.
- Nunca `kill` a mano. Para reiniciar el gateway: lanzador o botón de Canales, y verificar el log antes y después.
- Una parada manual (`--stop`) queda marcada; no se deshace sola.
- Ante `401`, `403`, `429`, `device_removed` o `conflict` en WhatsApp, parar las pruebas y registrar.

## Cómo se trabaja

- Cada ciclo: revisar el estado (log, procesos, sub agentes), decidir el siguiente paso con los informes, delegar en sub agentes con criterio de éxito, y anotar decisiones aquí.
- Prioridad de la noche: (1) disparador controlado de historial y prueba de identidad; (2) unir conversaciones duplicadas, con revisión del caso de 2.973 mensajes; (3) medios y descifrado; (4) bandeja y pruebas de navegador.
- Si algo es imposible, se diseña la alternativa: no se detiene el trabajo.

## Registro de decisiones

- 2026-12-15: el gateway se para por `--stop` del lanzador y se levanta al abrir Canales. Blindado (marca de parada manual, registro de origen).
- 2026-12-15: la identidad `@lid` y número divide conversaciones. Se unifica en ingesta y con un script de unión (pendiente de aplicar).
- 2026-12-15: se construye un disparador controlado de historial para probar identidad y cursor.
- 2026-12-15 (03:13 UTC): reinicio desde terminal con `reiniciar-whatsapp.sh`. Pid 911328 → 931152, conectado sin QR. Carga el interruptor `GATEWAY_HISTORY_PREFER_PN` (por defecto apagado) y el tiempo límite de subida de medios.
- 2026-12-15: prueba de identidad con el número autorizado: por `@lid` 50 mensajes (2,4 s); por número 0 (1,6 s). La regla "pedir por número" queda apagada.
- 2026-12-15: medios: antes del tiempo límite, 185 fallos "fetch failed" en el log; los fallos caen a ~7 s, no al límite, así que la causa es de conexión. Pendiente medir tras el reinicio.
- 2026-12-15 (03:17 UTC): tras el reinicio no hay actividad de historial en el log. Investigación en curso.
- 2026-12-15: envío desde terminal `scripts/launcher/enviar-mensaje.sh "<conversationId o jid>" "<texto>"`. Ruta `POST /api/local/enviar`, sin token, solo local (403 si la petición no es de 127.0.0.1); decisión del usuario: local basta, sin lista de destinos. Usa el mismo camino que la bandeja (`dispatchMessage` al outbox y `relayOutbox`). Prueba en seco: typecheck OK, 403 no local, dos argumentos obligatorios; no se envió ningún mensaje real.
- Regla de trabajo: no detenerse por un botón; si hace falta un reinicio, se hace con `reiniciar-whatsapp.sh` y se verifica en el log (ver `~/.claude/CLAUDE.md`).
- 2026-12-15: herramienta de terminal `scripts/launcher/reiniciar-whatsapp.sh` (`reiniciar`, `detener`, `estado`). Reutiliza las funciones de los botones de Canales (parada ordenada, marca de parada manual, arranque con sesión guardada) desde un script tsx, sin pasar por la web ni por el control de administrador HTTP. Solo acepta un subcomando, solo actúa sobre localhost y registra en app.log con origen `terminal` y el usuario del sistema. `estado` lee el último `gateway.heartbeat_state` de app.log, no la base, porque PGlite no admite dos procesos sobre la misma carpeta mientras la app está en marcha. Los botones de Canales siguen igual.
- 2026-12-15 (03:45 UTC): causa de los fallos de subida de medios: la URL de subida la genera la web (`packages/media-storage/src/config.ts:75`, `fs-storage.ts:60`, vía `apps/web/src/lib/runtime.ts:68`) con `MEDIA_PUBLIC_BASE_URL`, que no estaba definida y caía a `http://localhost:3000` (`config.ts:8`); la web escucha en 50298. Acción: copia en `apps/web/.backup-media-20261215/.env.local` y línea `MEDIA_PUBLIC_BASE_URL=http://localhost:50298` en `apps/web/.env.local` (el lanzador no la sobrescribe: no está en `lista_faltantes`). Pendiente de aplicar: la web no se ha reiniciado porque el lanzador no puede parar su app (no hay `app.pid`; la app en 50298 no la arrancó este lanzador), y no se mató a mano. Gateway sin tocar: conectado (`connected:true`). Verificación pendiente tras reinicio de la app.
