# Experimento: identidad @lid frente a @s.whatsapp.net en ON_DEMAND (2026-12-14)

Estado: NO EJECUTADO en vivo. Se paró antes de enviar ninguna petición ON_DEMAND.

## Copia de seguridad

- `apps/gateway-baileys/data/backup-antes-identidad-20261214-2110` (copia completa del directorio data, sin las copias anteriores que contiene).

## Por qué no se envió ninguna petición

1. El gateway vivo no tiene ruta para pedir historial de un JID concreto con la identidad elegida. `/api/history/control` solo pausa, reanuda o reintenta. Las peticiones ON_DEMAND las dispara la cola de backfill de forma automática, así que no se puede limitar a 3 peticiones con identidad controlada.
2. No hay identidad @lid conocida para el contacto autorizado. En `history.sqlite` solo existe `573000000001@s.whatsapp.net` (estado `pending`, 254 mensajes importados). No aparece ningún @lid vinculado en la tabla de chats, en la cola ni en el log.
3. El banco de pruebas previsto (`~/mcg-experimentos/exp7`) abriría una segunda conexión con la misma sesión, lo que la regla 3 prohíbe.

## Evidencia ya existente en el log (solo lectura)

- Peticiones ON_DEMAND registradas: 253 en total (246 a chats @lid, 7 a chats @s.whatsapp.net).
- Respuestas registradas: 111 (95 con mensajes, 16 con 0 mensajes).
- Para el JID autorizado (`573000000001@s.whatsapp.net`) hay 6 respuestas: 5 con 47 a 50 mensajes y 1 con 12 mensajes (proceso 301955, desde el arranque de la sesión).
- Timeouts en el log: 320 (líneas `timeout esperando la respuesta`). Estos no se han clasificado por identidad.
- Errores 401/403/429: no se encontraron en la sesión actual. Hay `device_removed` (3) y `conflict` (9) del 2026-12-05, anteriores a esta sesión.

## Pendiente para completar el experimento

- Obtener el @lid del contacto desde el propio gateway (mapeo LID-PN de Baileys) o desde un evento entrante que traiga `remoteJidAlt`, sin abrir otra conexión.
- Con ese dato, usar como mucho 3 peticiones ON_DEMAND (LID, PN y una repetición si hace falta), con 60 s entre peticiones y espera de 120 s por respuesta.
