# Experimento: envío real por la ruta de la bandeja (2026-12-15)

Contacto autorizado: 3126***4409. Mensaje previsto: "prueba envio 3 (director)". Máximo dos mensajes.

## Veredicto: (c) NO ENVIADO

No se envió ningún mensaje. No se llegó al envío porque la ruta de la bandeja no puede dirigirse a este número desde aquí. Ninguna escritura se hizo en la base de datos ni en el gateway.

## Ruta de envío identificada

1. `POST /api/inbox/conversations/:id/messages` (`apps/web/src/app/api/inbox/conversations/[id]/messages/route.ts`). Exige sesión con permiso `inbox:operate`.
2. `dispatchMessage` (`packages/core/src/use-cases/messaging.ts`): crea el mensaje sobre una conversación existente.
3. `relayOutbox`: reclama el outbox y llama al canal.
4. Cola `gateway_commands` y `gateway.pollCommands` / `sendMessage` (`apps/gateway-baileys/src/gateway.ts`): el gateway envía y devuelve `providerMessageId` con `ackCommand`.

## Motivo del bloqueo (evidencia)

- La app web responde en `localhost:50298` (HTTP 200 en `/acceso`), pero el endpoint de envío exige sesión y no hay credenciales disponibles para este experimento.
- La base web (Postgres, `DB_DRIVER=postgres`) tiene 7 conversaciones, 0 contactos con teléfono, 0 comandos en `gateway_commands` y 0 conversaciones con el JID del número. Sin conversación no hay destino en la ruta de la bandeja.
- Los canales de la base web aparecen en estado `connecting`, mientras el gateway informa `connected:true` (último latido 2026-12-15T19:16:45Z). Las dos fuentes no coinciden.
- Construir un envío propio (escribir en `gateway_commands` o crear contacto y conversación) incumple la instrucción de usar la misma ruta. No se hizo.

## Verificación en WhatsApp y acuses

No aplica: no hubo envío. Por tanto no se pidió historial con la sonda y no se buscaron acuses de entrega.

## Para completar la prueba

1. Crear (desde la UI, con sesión) el contacto 3126***4409 y su conversación en el canal de WhatsApp, o indicar qué conversación existente usar.
2. Confirmar que el canal de la base web vuelve a `connected` (o reconectar desde Canales).
3. Repetir el envío desde la bandeja con el texto acordado, y después la sonda de historial con cursor a +60 s.
