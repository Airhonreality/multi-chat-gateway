# E7 · Adaptador WhatsApp Cloud API (`cloud-api`)

Estado: adaptador y pruebas con fixtures sintéticos completados. Sin contacto con Meta.
Paquete: `packages/channel-cloud-api` (`@agency/channel-cloud-api`). Referencia: docs/03, 7.1 y 7.4; docs/07, E7.

## 1. Qué se implementó

- `CloudApiChannel` implementa `ChannelPort`. Envío con `POST /{apiVersion}/{phone_number_id}/messages` y `fetch` inyectado.
- Envío de texto (con control de ventana de 24 h) y de plantillas registradas (nombre, idioma y número de parámetros validados antes de la red).
- Clasificación de errores: 429, 5xx y fallos de red son transitorios; 401/403 y código 190 son `UNAUTHORIZED`; 131047 es `WINDOW_CLOSED`; 131030 es `INVALID_NUMBER`; el resto de 4xx es `PERMANENT`. Éxito con cuerpo no interpretable es `UNKNOWN` y no reintentable.
- Verificación de `X-Hub-Signature-256`: HMAC-SHA256 del cuerpo crudo, `timingSafeEqual`, rechazo de cabecera ausente o malformada.
- Verificación de suscripción (GET): `hub.mode=subscribe`, `hub.verify_token` y devolución de `hub.challenge`.
- Parseo de mensajes a `InboundEventV1` (texto, medios, ubicación, respuestas interactivas, botón de plantilla; el resto como `unsupported`) e idempotencia por id de mensaje de Meta.
- Parseo de estados `sent`, `delivered`, `read`, `failed` a `StatusUpdate`, y regla monótona `nextStatus` (nunca retrocede; `failed` no aplica tras `delivered`).
- Handler de webhook síncrono: firma, parseo, persistencia y solo entonces `200`. Si el sink lanza, responde `503` sin detalles y Meta reintenta.

## 2. Qué se probó con fixtures (113 pruebas, todas en verde)

- Suite de contrato compartida (`packages/contracts/test/channel-contract.ts`) ejecutada desde `packages/channel-cloud-api/test`, en 4 variantes: feliz, Graph 500, red caída y ventana cerrada (40 pruebas).
- Firma y suscripción (14): aceptar válida, rechazar alterada, ausente, malformada, de otro secreto, firma sobre bytes exactos, token y modo de suscripción incorrectos.
- Sincronía: base caída devuelve `503` y no confirma; reintento tras recuperación persiste una vez; caída a mitad de lote y reintento completo sin duplicados; reenvío idéntico sin duplicados; estados repetidos sin retroceso; firma inválida no toca la base (15).
- Envío: payload de texto y de plantilla, token fuera del cuerpo, clasificación de 16 respuestas de error, ventana cerrada sin red (30 en total).
- Parseo de los 5 fixtures sintéticos y de los casos no soportados (8). Estados (6).

Mutación comprobada: si el handler respondiera `200` ante un fallo de persistencia, 5 pruebas de sincronía fallan; si la verificación de firma aceptara todo, 3 pruebas de firma fallan.

Fixtures en `packages/channel-cloud-api/fixtures/`: texto, estado `delivered`, estado `read`, estado `failed` y respuesta a botón de plantilla. Son sintéticos (ver README del paquete).

Arnés de la suite de contrato: la suite recibe `signRequest(body)` de su llamador (obligatorio). El llamador de cloud-api pasa el HMAC real con el App Secret de prueba; el arnés ya no sustituye ningún marcador. Pruebas explícitas de rechazo de firmas falsas (`sha256=valid`, `sha256=tamperado`, digest de ceros, otro secreto, otro cuerpo) en `test/signature.test.ts`, a través de `CloudApiChannel.verifyInbound`.

## 3. Qué NO se probó

- Llamadas reales a `graph.facebook.com`. Todo el envío usa `fetch` simulado.
- Firma real de Meta. Solo se probó con firmas calculadas con un secreto falso.
- Aprobación de la aplicación de Meta, número de prueba, plantillas aprobadas y límites reales de envío.
- Webhook público y tráfico entrante real (ni Vercel ni túnel).
- Clasificación de códigos de error de Graph API frente a la documentación vigente. Los códigos están tomados de conocimiento previo y hay que contrastarlos.
- Versión de Graph API: no tiene valor por defecto; la fija el titular en la configuración.
- Ventana de reintentos de Meta (docs/03 pide verificar el valor vigente).
- CAS real sobre la base y persistencia Drizzle: el sink de pruebas es en memoria.
- `fetchStatus` (no implementado), `sendTyping` (no implementado), medios e interactivos salientes (devuelven `PERMANENT`), `channel_health_events` por calidad del número (no implementado).
- Reconciliación de envíos con resultado desconocido por `clientRef` (la lógica vive en el outbox, fuera de este paquete).

## 4. Pasos del titular (sin escribir valores en el repositorio)

1. Crear una cuenta en Meta for Developers y una aplicación de tipo Business con el producto WhatsApp.
2. Obtener el número de prueba de Meta y registrar los destinatarios de prueba.
3. Generar un verify token propio y aleatorio (por ejemplo, `openssl rand -hex 32`). Guardarlo en el gestor de contraseñas y cargarlo en la UI como secreto de nivel 1. No va en el repositorio ni en `.env` versionados.
4. Copiar el App Secret de la aplicación a la UI como `channel.cloud_api.app_secret`.
5. Generar un token de acceso de prueba y guardarlo como `channel.cloud_api.access_token`.
6. Fijar en la configuración la versión de Graph API vigente, según la documentación de Meta en el momento de la prueba.
7. Crear plantillas de prueba en el gestor de WhatsApp y anotar su nombre, idioma y número de parámetros en la configuración del canal.
8. Exponer la instancia de staging (Vercel, preferido) y configurar en Meta la URL del callback con el verify token. Suscribir el campo `messages`. La ruta del webhook se define en la composición de E7.
9. Verificar: la suscripción devuelve el challenge; un mensaje desde un teléfono de prueba aparece en la bandeja; una respuesta de la UI llega al teléfono; los estados `delivered` y `read` se reflejan.

## 5. Hallazgos para otras áreas (no editados aquí)

- **Suite de contrato (`packages/contracts/test/channel-contract.ts`):**
  - **Resuelto:** `z` se importa de `zod` (solo tipos). El caso "firma válida" usa `signRequest` inyectado. Los errores de tipos de `result.code`, del `expect(valor, mensaje)` y de `fetchStatus` están corregidos.
- **Resuelto:** `packages/channel-cloud-api` tiene `tsconfig.test.json` (incluye `test/`) y el script `typecheck` lo ejecuta. `packages/mock` sigue sin esa comprobación.
- **Core (`packages/core/src/ports.ts`):**
  - `SendContext` no lleva destinatario ni fecha del último inbound. El adaptador usa `resolveRecipient` inyectado. Conviene que el caso de uso lo aporte.
  - `ChannelPort.parseInbound` no devuelve estados. Los estados salen por `parseWebhook`. Un método `parseStatuses` en el puerto lo haría explícito.
- **Persistencia (db/core):** la regla monótona y el CAS deben aplicarse en el repositorio real. `nextStatus` está exportada para ello.
- **Lockfile:** `pnpm install` añadió el importer del paquete y, además, reajustó sufijos de peers de entradas de `apps/web` (`eslint-config-next`, `eslint-plugin-import`). Revisar en el PR.

## 6. Verificación

```bash
export PATH=/home/airhon/.local/bin:$PATH
pnpm --filter @agency/channel-cloud-api typecheck   # src/ y test/ (tsconfig.test.json)
pnpm --filter @agency/channel-cloud-api test        # 113 pruebas
pnpm --filter @agency/channel-cloud-api lint
pnpm depcruise                                       # desde la raíz
```

## 7. Cierre de la ruta de webhook (E6/E7, en mock)

La ruta `apps/web/src/app/api/webhooks/whatsapp/route.ts` conecta el handler de `@agency/channel-cloud-api` con el puerto de persistencia del contenedor. Lógica y pruebas detalladas en `docs/decisions/e6-jobs-realtime.md`, §10.

Puntos cerrados:
- **Suscripción (GET):** `hub.challenge` con el verify token de `WHATSAPP_VERIFY_TOKEN`; 403 en otro caso.
- **Firma (POST):** `X-Hub-Signature-256` sobre los bytes exactos; 401 sin persistir. Con `WHATSAPP_APP_SECRET` vacío, falla cerrado.
- **Persistencia:** cada mensaje pasa por `processInboundJob`, idempotente por id de mensaje de Meta. 200 solo con todo persistido.
- **Fallo de persistencia:** 503 sin detalles; el reintento de Meta no duplica.
- **Secretos:** solo desde el entorno. Las claves están vacías en `.env.production.example`.
- **Excepción de autenticación:** la ruta se autentica por firma o verify token, no por sesión.

Cerrado después (ver `docs/decisions/e6-jobs-realtime.md`, §11):
- **Estados de entrega:** `applyStatus` aplica `sent`, `delivered`, `read` y `failed` con `applyDeliveryStatus` (core), buscando el mensaje por `providerMessageId`. Un mensaje desconocido responde 200 y se registra.
- **Disparo de IA:** un mensaje entrante con la conversación en `AI_ON` emite `ai.run.requested` una vez (id `ai-run:<messageId>`).

Pendiente:
- Sin verificar: Meta real, App Secret y verify token reales, ventana de reintentos de Meta y base de datos real.
- Adaptador de base de datos: implementar `MessageReceiptRepository` con CAS.
- Recibo que llega antes de que el relay guarde el `providerMessageId`: se pierde (ver §11 de e6).
- Duplicación de la regla monótona: `packages/channel-cloud-api/src/status.ts` (`nextStatus`) y `messageCanTransition` en core. Deben unificarse.
