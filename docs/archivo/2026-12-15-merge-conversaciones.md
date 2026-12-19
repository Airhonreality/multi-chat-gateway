# Fusión de conversaciones duplicadas por @lid (2026-12-15)

## 1. Causa

Un mismo contacto de WhatsApp puede llegar con dos identificadores:

- **Historial** (`packages/core/src/use-cases/history.ts`, `identityId = channelIdentityId(org, chatJid)`): usa el JID de teléfono, p. ej. `573000000001@s.whatsapp.net`. Ese fue el hilo que creó el historial importado.
- **Tiempo real** (`packages/core/src/use-cases/messaging.ts`, `identityId = channelIdentityId(org, externalContactId)`): el gateway envía `externalContactId = message.jid` (`apps/gateway-baileys/src/gateway.ts:92`). Cuando WhatsApp usa LID, ese JID es `280293961420929@lid`.

`identity_id` es un UUID v5 del par (organización, id externo). Dos ids externos distintos dan dos identidades y, por tanto, dos conversaciones. La tabla `contact_identities` estaba vacía (0 filas) y la ingesta en vivo no la consulta, así que nada une los dos hilos.

El mapeo LID↔número existe solo en el gateway (`lid-mapping-*.json`, y `resolvePn` en `apps/gateway-baileys/src/socket.ts`). El evento que recibe la web no lo incluye.

## 2. Cambio para mensajes futuros

- `packages/contracts/src/schemas.ts`: `InboundEventV1.alternateContactId` (opcional, nullable). Es el JID de teléfono del mismo contacto cuando `externalContactId` es un `@lid`.
- `packages/core/src/use-cases/messaging.ts`: si hay `@lid` y `alternateContactId` termina en `@s.whatsapp.net`, el hilo se calcula con el número (crea o reutiliza la conversación) y el `@lid` se guarda como identidad alternativa del contacto. Sin mapeo, el comportamiento es el anterior.
- `packages/core/src/application.ts`: puerto opcional `contactIdentities` (`saveAlias`, idempotente).
- `packages/db/src/repositories.ts` y `live-container.ts`: implementación Drizzle y cableado en la unidad de trabajo. `resolveTarget` prefiere el número al `@lid` al elegir el destino de envío.

**Pendiente en el gateway (no tocado, lo lleva otro agente):** `toEvent` en `apps/gateway-baileys/src/gateway.ts` debe rellenar `alternateContactId` con `resolvePn(jid)` cuando `jid` termina en `@lid`. Sin ese cambio el código web no recibe el número y el comportamiento sigue siendo el anterior.

## 3. Consolidación de duplicados existentes

Script: `scripts/db/merge-lid-conversations.mjs`. Por cada par, en su propia transacción:

- Guardas (si una falla, el par no se toca): los mensajes del `@lid` tienen seq contiguos, son posteriores a todos los del número, no hay borradores, ejecuciones de IA, notas ni envíos pendientes.
- Mueve los mensajes del `@lid` a la conversación del número, con seq a continuación y en el mismo orden de seq. No borra filas.
- Actualiza la conversación del número (`last_seq`, `version`, fechas y no leídos) y cierra la del `@lid` (`status = 'closed'`, sin no leídos). La fila se conserva.
- Inserta en `contact_identities` el `@lid` y el JID de teléfono para el contacto del número.

`inbound_events` no tiene `conversation_id`; se enlaza con los mensajes por `client_ref`. No hay que moverlo.

**Reversión:** los mensajes movidos tienen seq > `last_seq` previo de la conversación del número. Para devolverlos a la conversación `@lid`, se les pone su seq original (seq - `numberLastSeqBefore`), se reasigna `conversation_id` y se reabre la `@lid`. Las filas de `contact_identities` añadidas se borran.

### Pares (antes → después)

| @lid | Conv. @lid (cerrada) | Conv. número | Contacto número | Mensajes movidos | last_seq número antes → después |
|---|---|---|---|---|---|
| 280293961420929@lid | 2c18f78b-be98-4124-8616-8581a48fc3f6 | f5e1a72d-d758-47ff-81d2-0a6f3ca4d581 | 9d3eb072-9b41-465b-a5f2-75cd1d04e6f9 | 3 | 259 → 262 |
| 10011719761986@lid | be142f57-dbe0-4352-8ca2-6110b8d8f68d | ab51710c-cb4d-417e-9dc3-ce7a320a0d1a | 0dcd081e-d2ba-4ac1-ab41-62ff741d5af8 | 2 | 1205 → 1207 |
| 171025614532672@lid | 5faf5ae2-cb2d-4e67-afbe-dd30b1c4122c | 78b18eb3-9559-48d5-85dd-f01ae495ba19 | feb0efe6-7cb9-42b0-be35-dd37c34e85e6 | 153 | 3262 → 3415 |
| 196186069811429@lid | b7c45082-9338-4535-87e9-343905c3890f | 1fd78add-7c28-4223-8263-b647a23b60c0 | f53ecf18-006e-4b66-bf4b-9ff78e8bf434 | 4 | 336 → 340 |
| 258574311755869@lid | 7ca9f70e-b6c7-49d7-be3a-4afc3407fd05 | 29af4c1c-2104-47f9-b41b-c48845debbc9 | 0dda1765-4626-44f3-9d61-f63c8c7bc65e | 2 | 373 → 375 |
| 3990142070869@lid | caef3273-3a11-4c8e-bcc4-f856a2b8a4e5 | 2fe43437-be02-4ac2-ba57-959259776279 | 42812ce0-89d9-4e6a-a858-bdb9b85ef967 | 10 | 41 → 51 |
| 46983402274890@lid | a23a3696-97bc-4d25-8f34-34fd17ba17c4 | 00e37100-b6cb-416b-a232-c6a4ab343d1c | 30e7a854-245b-470a-bbdd-569287b0cff1 | 1 | 258 → 259 |
| 68037130592393@lid | 2b27dac0-c857-479d-819f-338565efd387 | a3e60709-965f-4f17-a3ce-0db5fb2085f9 | cf97a666-e3da-4050-bd3e-7b3c2be2cc21 | 2973 | 26 → 2999 |

Los mensajes de la fila 68037 son 2973 salientes del operador a un `@lid`. Es el volumen más grande y conviene revisarlo antes de aplicar.

Contactos de las conversaciones `@lid` (p. ej. `c6777ced-…` para `2c18f78b-…`): no se borran ni se reasignan. Quedan sin conversación abierta.

Quedan fuera: 57 conversaciones `@lid` tienen mapeo en disco pero no tienen conversación del número. Con el cambio de la sección 2 se enrutan al número cuando llegue un mensaje nuevo. No se tocan ahora.

### Estado de aplicación

- **Copia de seguridad:** `apps/web/.backup-identidad-20261215/.pglite-data` (98.148.531 bytes, 1209 ficheros, igual que el original). Git la ignora.
- **Ensayo:** en una copia de trabajo (`/tmp/pg-ensayo`) los 8 pares pasan las guardas y se aplican.
- **Base viva (`.pglite-data`): sin cambios.** PGlite corre dentro del proceso `next-server` del lanzador. Escribir en su directorio con la app en marcha puede corromper los datos y no se reinició nada, según la instrucción. Para aplicar: `scripts/launcher/multichatgateway.sh --stop`, luego `node scripts/db/merge-lid-conversations.mjs <repo>/.pglite-data <pares.json> --apply`, luego volver a arrancar.

## 4. Verificación en la copia de ensayo

```sql
select id, status, last_seq, version from conversations
 where id in ('2c18f78b-be98-4124-8616-8581a48fc3f6','f5e1a72d-d758-47ff-81d2-0a6f3ca4d581');
-- 2c18f78b: closed, last_seq 3, 0 mensajes
-- f5e1a72d: open,   last_seq 262, 262 mensajes

select count(*) from conversations
 where contact_id = '9d3eb072-9b41-465b-a5f2-75cd1d04e6f9' and status = 'open';
-- 1

select seq, provider_message_id, body from messages
 where conversation_id = 'f5e1a72d-d758-47ff-81d2-0a6f3ca4d581' and seq >= 259 order by seq;
-- 262 | AC125997C2D98658F155A1AB22E67ECC | "Hola"
```

Integridad tras aplicar en la copia: 27.918 mensajes antes y después, 0 seq nulos, 0 seq duplicados por conversación.

Nota de orden: en la conversación `@lid` el mensaje seq 2 (no soportado) tiene `created_at` 2026-12-07 y el seq 1 tiene 2026-12-14. Se conserva el orden de seq, que es el de llegada.

## 5. Tests

- `packages/core/test/lid-routing.test.ts`: 8 casos nuevos (con mapeo, con conversación previa del número, varios mensajes, sin repositorio de identidades, sin mapeo, alternate inválido, número normal sin cambios).
- `packages/db/test/contact-identity-alias.test.ts`: 2 casos nuevos (idempotencia y no reasignar un `@lid` de otro contacto).
