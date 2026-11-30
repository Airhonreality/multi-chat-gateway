import type { SecretsPort } from "@agency/core";

/** Nombre lógico del token de envío en la tabla `secrets` (docs/06, sección 2.2). */
export const CLOUD_API_ACCESS_TOKEN_SECRET = "channel.cloud_api.access_token";

/**
 * Proveedor de `getAccessToken` para `CloudApiConfig`: lee el token del secreto de nivel 1 del canal
 * en cada envío, a través de SecretsPort. No lee el entorno. Si el secreto no existe o no se puede
 * descifrar, la promesa rechaza y el envío responde TRANSIENT (no se llama a Meta sin token).
 */
export function accessTokenFromSecrets(secrets: SecretsPort, organizationId: string): () => Promise<string> {
  return () => secrets.get({ organizationId, name: CLOUD_API_ACCESS_TOKEN_SECRET });
}
