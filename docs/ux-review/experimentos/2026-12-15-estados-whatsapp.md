# Experimento: estados de WhatsApp (status@broadcast) aparecían en la bandeja (2026-12-15)

Hora de referencia: America/Bogota (UTC-5). Síntoma verificado por el usuario: los estados (historias) de WhatsApp aparecían como mensajes de un contacto en la bandeja; en el chat del teléfono no existen.

## 1. Causa
- La ruta del historial ya descartaba `status@broadcast` (`history/mapper.ts`, línea 214).
- La ruta en vivo no lo hacía: un texto con `remoteJid` `status@broadcast` pasaba por `toIncomingText` (`socket.ts`) y `onMessage` (`gateway.ts`), se enviaba al webhook como evento inbound y creaba conversación.

## 2. Cambios
- `apps/gateway-baileys/src/socket.ts`: nuevo `esEstado(jid)` (`status@broadcast` o cualquier `...@broadcast`).
- `apps/gateway-baileys/src/gateway.ts`: en `onMessage`, un estado no va al webhook. Se cuenta en `estadosOmitidos` y se registra `gateway.status_skipped` con `{ omitidos }` (sin JID ni nombre del remitente).
- `apps/web/src/lib/estados-whatsapp.ts`: `esEstadoWhatsapp(jid)`, mismo criterio.
- `apps/web/src/app/api/webhooks/baileys-gateway/route.ts`: un evento inbound de estado responde 200 y no llama a `ingestInbound` (defensa en profundidad).
- Tests nuevos: `apps/gateway-baileys/test/status-filter.test.ts`, `apps/web/src/lib/estados-whatsapp.test.ts`, `apps/web/src/app/api/webhooks/baileys-gateway/route.test.ts`.

## 3. Tests y typecheck (antes / después)
| Proyecto | Tests antes | Tests después | Typecheck |
|---|---|---|---|
| apps/gateway-baileys | 137 (13 archivos) | 140 (14 archivos) | sin errores antes y después |
| apps/web | 247 (32 archivos) | 250 (34 archivos) | sin errores antes y después |

Los 3 tests nuevos del gateway: un estado no llama a `postInbound` y suma al contador; un mensaje normal sí llama; `esEstado` distingue chats. Los de la web: un estado responde 200 sin ingesta; un mensaje normal pasa a la ingesta.

Nota: `apps/web` importa `@agency/channel-baileys-client/protocol` sin tenerlo en sus dependencias. En el test de ruta se sustituye ese módulo por un validador que acepta el sobre. Es un problema previo, no se ha tocado.

## 4. Recuento de mensajes de estados en la base (PENDIENTE)
- La base de la app no se ha abierto: está viva y el dato queda pendiente.
- El historial del gateway (`history.sqlite`) no aplica: los estados no van a su cola.
- Criterio para contarlos después (solo SELECT, con la app parada o en copia):
  - Conversaciones: `SELECT count(*) FROM conversations WHERE chat_jid LIKE '%@broadcast';`
  - Eventos recibidos: `SELECT count(*) FROM inbound_events WHERE payload_raw->>'externalContactId' LIKE '%@broadcast';`
  - Mensajes: los de esas conversaciones (`messages.conversation_id`).
- Limpiar esas conversaciones no forma parte de este experimento: queda a decisión del usuario.

## 5. Reinicio
- `scripts/launcher/reiniciar-whatsapp.sh reiniciar`: el gateway se paró (pid 1246018) y arrancó con pid 2991002 a las 10:33:16, después de la última edición del gateway (10:31:30).
- Estado tras ~90 s: `Conectado a WhatsApp: sí`, último latido `connected: true`.
- La web: no hace falta reiniciarla. Corre en `next dev` (pid 1245818), que recompila la ruta al guardar. El filtro del gateway, que es el que corta el problema, ya está activo.

## 6. Pendiente
- Confirmar en la bandeja real que dejan de aparecer estados nuevos.
- Recuento de la base (apartado 4).
