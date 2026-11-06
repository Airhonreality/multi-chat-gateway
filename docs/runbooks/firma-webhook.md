# Runbook · Fallo de firma del webhook

**Ámbito:** verificación de `X-Hub-Signature-256` en el webhook de WhatsApp Cloud API (`packages/channel-cloud-api/src/signature.ts`). Las llamadas con firma inválida se rechazan antes de tocar la base (`webhook-sync.test.ts`, "firma de otro secreto: 401 aunque la base esté caída").

**Estado del webhook:** la ruta HTTP del webhook de Meta todavía no existe en `apps/web` (es E7). Este runbook describe el procedimiento previsto con el verificador ya implementado.

## Síntoma

- Meta reintenta entregas y los mensajes entrantes no aparecen en la bandeja.
- En los registros del servidor aparecen los códigos `SIGNATURE_MISSING`, `SIGNATURE_MALFORMED` o `SIGNATURE_MISMATCH` (`packages/channel-cloud-api/src/signature.ts`). Respuesta `401`.
- En el panel de Meta, las entregas del webhook aparecen como fallidas.

## Diagnóstico

1. Verificar el verificador con sus pruebas (no requiere red):

   ```bash
   export PATH=/home/airhon/.local/bin:$PATH
   pnpm --filter @agency/channel-cloud-api exec vitest run signature webhook-sync
   ```

   Si fallan, el problema está en el código (orden de verificación, bytes del cuerpo, cabecera). Si pasan, el secreto configurado no coincide con el de Meta.

2. Revisar la causa en el registro de Vercel (procedimiento vigente de Vercel, verificar).
3. Comparar la huella del secreto, no el valor. La tabla `secrets` guarda `fingerprint` (últimos caracteres). Comparar con los últimos caracteres del App Secret en el panel de Meta. **No copiar ni pegar el secreto en un ticket ni en un chat.**
4. Causas frecuentes:
   - App Secret rotado en Meta sin actualizar `channel.cloud_api.app_secret`.
   - Un proxy o reescritura que modifica el cuerpo antes del handler. La firma se calcula sobre los bytes crudos.
   - Secreto de otra aplicación de Meta (entorno de prueba frente a producción).

## Mitigación

1. Si el App Secret cambió: registrar la nueva versión de `channel.cloud_api.app_secret` desde la UI de secretos (rotación según doc 06, sección 4.2). Revocar la versión anterior. Meta reintentará las entregas pendientes; la ingesta es idempotente por `(canal, id externo)`.
2. Si el cuerpo se altera en la ruta: corregir la configuración del proxy o el runtime para que el handler reciba el cuerpo sin transformar.
3. Verificar con una entrega de prueba desde el panel de Meta y comprobar que el mensaje aparece en la bandeja.

## Rollback

- Si la nueva versión del secreto es incorrecta: quitar `revoked_at` de la versión anterior, solo si el App Secret anterior sigue vigente en Meta.
- No desactivar la verificación de firma como solución. Es la única barrera contra entradas falsas.

## Estado del ejercicio

- **No ejecutado.** Depende de la ruta del webhook (E7) y de un número de prueba de Meta, que requieren cuenta del titular.
- Ejecutado en este repositorio: `signature` y `webhook-sync` de `@agency/channel-cloud-api` (ver `docs/decisions/e12-endurecimiento.md`).
