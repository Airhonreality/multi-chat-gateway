# Runbook · Elementos del outbox en `dead` o mensajes `failed`

**Ámbito:** envíos salientes que agotaron sus intentos o fallaron de forma permanente (`docs/03-mensajeria.md` §4.4 y §5.3). Relacionado con el escenario `envio-fallido` (`docs/decisions/e6-jobs-realtime.md` §9).

## Síntoma

- `/admin/health` muestra la cola de jobs en estado `atencion` y `Dead` mayor que 0.
- En la bandeja, un mensaje del operador aparece con estado `failed` y el texto conservado.

## Diagnóstico

**Mock o local (lo que existe hoy):**

```bash
export PATH=/home/airhon/.local/bin:$PATH
# Con el servidor local en marcha (ver docs/runbooks/carga.md, sección de arranque):
curl -s http://localhost:3000/admin/health | grep -o 'data-count="dead">[0-9]*'
```

Comportamiento esperado según las pruebas del repositorio (ejecutables sin red):

```bash
pnpm --filter @agency/core exec vitest run jobs         # relay: permanente -> failed + dead; transitorio agotado -> failed + dead
pnpm --filter @agency/mock exec vitest run outbox       # outbox: transitorio -> retry; permanente -> dead
```

**Producción (cuando el adaptador de base esté cableado, E5/E12):** consultas sobre las tablas de `packages/db/src/schema.ts`:

```sql
select status, count(*) from outbox group by status;

select id, kind, attempts, last_error, updated_at
from outbox
where status = 'dead'
order by updated_at desc
limit 20;

-- Mensajes fallidos de la organización: estado y error guardado.
select id, conversation_id, status, error, created_at
from messages
where status = 'failed'
order by created_at desc
limit 20;
```

Clasificar cada caso por `last_error` (campo `code`):

| Causa | Señal | Acción |
|---|---|---|
| Error permanente del canal (destinatario, plantilla, política) | `code` permanente; `attempts` bajo | Corregir el dato o usar plantilla; reenviar desde la bandeja |
| Transitorio que agotó los 8 intentos | `attempts` = 8; errores de red o 5xx | Comprobar el estado del proveedor; reenviar cuando se recupere |
| Resultado `unknown` | Mensaje en `unknown`, no en `failed` | **No reenviar.** Comprobar en WhatsApp o en el proveedor |

## Mitigación

1. Corregir la causa (dato del contacto, ventana de 24 h, plantilla, o estado del proveedor).
2. Reenviar desde la bandeja con el botón de reintento. Por API: `POST /api/inbox/messages/:id/retry`. Solo reintenta mensajes `failed`; crea un mensaje nuevo con el mismo texto (`retryMessage`, `packages/core/src/use-cases`).
3. No modificar filas de `outbox` a mano. Si hace falta un reencolado, abrir un incidente y documentar el motivo.

## Rollback

- El reintento no es destructivo: si el reenvío falla de nuevo, el mensaje queda `failed` y no se duplica en el destinatario.
- Rollback de código: revertir el despliegue a la versión anterior (verificar el procedimiento vigente de Vercel). No revertir migraciones de base: son hacia adelante (`docs/06-instalacion-y-secretos.md`, sección 7). Para volver a un estado anterior de datos, usar una rama de Neon con autorización del titular (verificar el procedimiento vigente de Neon).

## Estado del ejercicio

- **No ejecutado en un ejercicio con una instancia real.** Pendiente de la prueba de E12 con Neon y Vercel.
- Ejecutado en este repositorio: las pruebas automatizadas indicadas arriba (ver el registro de verificación en `docs/decisions/e12-endurecimiento.md`).
