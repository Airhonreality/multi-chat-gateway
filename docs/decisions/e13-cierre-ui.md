# E13 · Cierre de la brecha de nivel 1 en la ola 1

Estado: aceptada (2026-11-06). Complementa `e13-ui-admin.md`, que dejaba abierto que el webhook, el envío
y el presupuesto leyeran el entorno en lugar de la configuración de la UI.

## Contexto

La ola 1 guarda en la UI (`/canales`, `/ajustes/ia`) las credenciales de WhatsApp y el presupuesto diario,
pero el código seguía leyendo el entorno:

- El webhook leía `WHATSAPP_APP_SECRET` y `WHATSAPP_VERIFY_TOKEN` (`whatsappSecretsFromEnv`).
- El límite diario que aplicaba el motor era una constante de `MOCK_AI_CONFIG` (5 USD). El valor guardado
  en `/ajustes/ia` no llegaba al núcleo.
- El envío (`CloudApiChannel`) ya recibía el token por inyección (`getAccessToken`), pero ninguna ruta de
  producción lo cableaba. No existía una lectura de entorno que quitar.

## Decisión

1. **Webhook de WhatsApp.** El App Secret y el verify token salen de la tabla `secrets` (descifrados por
   `SecretsPort`), con caché de 30 s por proceso y por puerto de secretos. El canal sale de `channels`
   (propietario de la instancia). Si falta el canal o alguna credencial, la ruta responde **503** con un
   mensaje que indica `/canales`. No hay 401 ni 403 silenciosos por falta de configuración. Un error de
   infraestructura (base, descifrado) responde 503 genérico y deja el detalle en logs redactados.
2. **Envío de cloud-api.** `accessTokenFromSecrets(secrets, organizationId)` (paquete `channel-cloud-api`)
   lee `channel.cloud_api.access_token` en cada envío. Si no existe, el adaptador responde error transitorio
   y no llama a Meta.
3. **Presupuesto de IA.** `aiPipelineConfigFor` (apps/web) lee `app_settings.ai.dailyBudgetUsd` y lo pasa
   al núcleo en `dailyLimitMicroUsd`. El núcleo no cambia: ya recibía el límite por parámetro. Sin ajuste
   guardado, el respaldo es `AI_BUDGET_USD_DAILY` (validada por `loadEnv`, opcional) y, si tampoco existe,
   5 USD. El resolutor se usa en el manejador en proceso (`attachAiRunHandler`) y en la función de Inngest.

## Consecuencias

- En modo mock no hay tabla de secretos de la instancia. El webhook de mock responde 503 hasta que haya
  configuración; las pruebas de firma con secretos usan `whatsappReceive` con secretos inyectados.
- `AI_BUDGET_USD_DAILY` deja de ser la fuente de verdad. Cambiarla en Vercel no cambia el límite si hay un
  presupuesto guardado en `/ajustes/ia`.
- La rotación de un secreto de WhatsApp se aplica en el webhook en un máximo de 30 s.

## Pruebas

- `packages/core/test/env-budget.test.ts`: formato de `AI_BUDGET_USD_DAILY` y conversión a micro-USD.
- `packages/channel-cloud-api/test/credentials.test.ts`: el Bearer es el del puerto y no se llama a Meta sin token.
- `apps/web/tests/e2e/secretos-canales-pg.spec.ts` (Postgres real): firma válida con el secreto de la base;
  firma con el secreto del entorno y la base distinta, 401; sin configuración, mensaje claro; envío con el
  token de la base; presupuesto de la UI que corta la IA al superarlo.
- `apps/web/tests/e2e/webhook-live-pg.spec.ts` y `webhook-whatsapp.spec.ts`: adaptados a la configuración
  de la base y a la respuesta 503 del servidor de mock.

## Pendiente (no cubierto en esta ola)

- **Cableado del envío en live.** El contenedor live sigue usando `SimulatedChannel` para el relay. Falta
  instanciar `CloudApiChannel` con `accessTokenFromSecrets` cuando `CHANNEL_MODE=real`, y decidir
  `apiVersion` (el titular la fija según la documentación vigente de Meta).
- **`/admin/health`** todavía muestra el límite desde `AI_BUDGET_USD_DAILY`, no desde `/ajustes/ia`.
- **`docs/runbooks/presupuesto-ia.md`** y **`docs/decisions/e13-ui-admin.md`** (§ presupuesto) describen el
  comportamiento anterior y deben actualizarse.
