# Runbook · Corte de realtime

**Ámbito:** entrega en vivo de mensajes a la bandeja. Hoy es SSE propio en proceso (`GET /api/realtime/stream`, `docs/decisions/e6-jobs-realtime.md` §4). La decisión sobre Ably está pendiente (`docs/decisions/e6-jobs-realtime.md` §9, punto c).

## Síntoma

- Los mensajes nuevos no aparecen hasta recargar la página.
- En la página, `<html data-realtime>` vale `reconnecting` o `closed` (`apps/web/src/lib/use-conversation-stream.ts`).
- En `/admin/health`, la "Última entrega" de realtime está muy desfasada respecto a la actividad.

## Diagnóstico

1. Comprobar el flujo SSE directamente. Con el servidor mock en marcha:

   ```bash
   curl -N --max-time 40 -H "Accept: text/event-stream" \
     "http://localhost:3000/api/realtime/stream?channel=conv:e0000000-0000-4000-8000-000000000001&since=0"
   ```

   Se espera la cabecera `text/event-stream` y comentarios `: keepalive` cada 15 s. Si la respuesta es `400`, el canal no tiene el formato `conv:<uuid>`.

2. Comprobar que el bus entrega: publicar un entrante simulado (solo mock fuera de producción) y ver si cambia la "Última entrega":

   ```bash
   curl -s -X POST http://localhost:3000/api/realtime/simulate-inbound \
     -H 'Content-Type: application/json' \
     -d '{"conversationId":"e0000000-0000-4000-8000-000000000001","text":"prueba de corte"}'
   curl -s http://localhost:3000/admin/health | grep -A2 "Realtime"
   ```

3. Pruebas automatizadas de reconexión y recuperación por `seq` (requieren los navegadores de Playwright instalados):

   ```bash
   pnpm --filter web exec playwright test realtime
   pnpm --filter @agency/mock exec vitest run realtime
   ```

## Mitigación

- La reconexión la hace el navegador (`EventSource`) con `Last-Event-ID`. Si el buffer del servidor ya no alcanza el último `seq`, el stream envía `event: resync` y el cliente recarga la conversación. No hace falta intervenir.
- Si el stream devuelve `500` o se cierra al instante: revisar el registro del servidor y el estado del despliegue.
- Limitación conocida: el buffer está en memoria del proceso. Un reinicio o un cambio de instancia en Vercel pierde el buffer, y los eventos no llegan a otras instancias. En producción esto es un fallo de diseño, no un incidente puntual, y es el motivo de la decisión pendiente sobre Ably (`docs/03-mensajeria.md` §6.4).
- Mientras tanto, el operador puede recargar la conversación: los mensajes persisten en la base y la vista se reconstruye desde ella.

## Rollback

- Revertir el despliegue a la versión anterior si el corte empezó con un cambio de código (procedimiento vigente de Vercel, verificar).
- No cambiar la lógica de `since`/`Last-Event-ID` en caliente.

## Estado del ejercicio

- **No ejecutado en un ejercicio con una instancia real.** En producción no existe aún el bus de realtime (Ably sin decidir).
- Ejecutado en este repositorio: las pruebas de `realtime.spec.ts` y `realtime.test.ts` indicadas arriba, cuando se hayan verificado (ver `docs/decisions/e12-endurecimiento.md`).
