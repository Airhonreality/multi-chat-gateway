# @agency/channel-cloud-api

Adaptador de WhatsApp Cloud API (docs/03, sección 7.1). Implementa `ChannelPort` de `@agency/core`
y el handler de webhooks: verificación de firma `X-Hub-Signature-256`, verificación de suscripción,
parseo de mensajes y estados, y persistencia síncrona con `503` ante fallo.

Sin dependencias externas salvo `zod` (catálogo del monorepo). El cliente HTTP (`fetch`) se inyecta.

## Uso (resumen)

```ts
const channel = new CloudApiChannel({
  organizationId, channelId, phoneNumberId,
  apiVersion,              // obligatoria: la fija el titular según la documentación vigente de Meta
  fetch,                   // inyectado; en producción, el fetch del runtime
  getAccessToken,          // devuelve el token desde el SecretsPort (nivel 1)
  resolveRecipient,        // conversación -> wa_id y último inbound
  templates,               // plantillas aprobadas: nombre, idioma y nº de parámetros
});

// POST del webhook: pasar el cuerpo crudo (bytes), no un JSON re-serializado.
const res = await handleWebhookPost({ headers, rawBody }, cfg, secrets, sink);

// GET de suscripción (hub.mode, hub.verify_token, hub.challenge).
const sub = handleWebhookVerification(query, secrets);
```

El `WebhookSink` que implementa el composition root debe:
- `saveInbound`: idempotente por `providerEventId` (id de mensaje de Meta). Devuelve `inserted`.
- `applyStatus`: aplicar `nextStatus` con CAS sobre la fila actual. Si lanza, el handler responde `503`.

## Pruebas

```bash
pnpm --filter @agency/channel-cloud-api typecheck   # src/ y test/ (tsconfig.test.json)
pnpm --filter @agency/channel-cloud-api test        # incluye la suite de contrato compartida
pnpm --filter @agency/channel-cloud-api lint
```

La suite de contrato (`packages/contracts/test/channel-contract.ts`) se ejecuta desde `test/channel-contract.test.ts`,
con un fetch simulado. La suite recibe `signRequest(body)` del llamador: aquí es el HMAC-SHA256 real con el App Secret
de prueba. No hay sustitución de marcadores en el arnés.

## Fixtures: son sintéticos

Los archivos de `fixtures/` **no son grabaciones reales**. Están escritos a mano con el formato del webhook de Meta:

- Números ficticios: el contacto es `5550000001` (equivale a `+5550000000` con prefijo de prueba) y el número del negocio es `5550000000`.
- IDs ficticios: `wamid.FICTICIO_*`, `phone_number_id` `100000000000001`, WABA `100000000000000`.
- Ningún token, secreto ni dato personal real. El App Secret y el verify token de las pruebas son cadenas falsas
  definidas en `test/helpers.ts`.

Si en el futuro se graba un webhook real desde staging, **debe anonimizarse antes de guardarlo en el repositorio**:
sustituir teléfonos, `wa_id`, nombres de perfil, `wamid`, `phone_number_id`, IDs de WABA, URLs de media y cualquier
campo de token o firma. Un fixture real sin anonimizar no se fusiona.
