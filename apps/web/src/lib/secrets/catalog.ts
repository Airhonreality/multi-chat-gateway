/**
 * Catálogo de secretos de nivel 1 que gestiona la UI (docs/06, sección 2.2). Los nombres son los
 * lógicos de la tabla `secrets`. El valor nunca sale de aquí hacia la UI: solo la huella.
 *
 * Una instancia tiene un único canal cloud-api en esta ola: los nombres de `channel.cloud_api.*` son
 * únicos por organización (índice parcial de `secrets`).
 *
 * Las claves de proveedor de IA usan una lista cerrada, una por preset (`ai.<preset>.api_key`): el
 * nombre determina el preset y, con él, la URL base de la sonda. Un patrón abierto `ai.<id>.api_key`
 * no tendría preset que probar y dejaría fijar nombres mal escritos. Las conexiones creadas desde la
 * pantalla de ajustes guardan su clave bajo `ai.<uuid>.api_key` por otro camino (no pasa por aquí).
 */
export const SECRET_NAMES = [
  "channel.cloud_api.access_token",
  "channel.cloud_api.app_secret",
  "channel.cloud_api.verify_token",
  "ai.anthropic.api_key",
  "ai.openrouter.api_key",
  "ai.deepseek.api_key",
  "ai.openai.api_key",
  "ai.personalizado.api_key",
] as const;

export type SecretName = (typeof SECRET_NAMES)[number];

export interface SecretDefinition {
  name: SecretName;
  label: string;
  help: string;
  /** remote: se prueba contra el proveedor. format: solo formato (no hay llamada posible sin más datos). */
  probe: "remote" | "format";
  maxLength: number;
}

export const SECRET_DEFINITIONS: Record<SecretName, SecretDefinition> = {
  "channel.cloud_api.access_token": {
    name: "channel.cloud_api.access_token",
    label: "Token de acceso de WhatsApp Cloud API",
    help: "Token del usuario del sistema de Meta. La prueba llama a la API de Meta con ese token.",
    probe: "remote",
    maxLength: 512,
  },
  "channel.cloud_api.app_secret": {
    name: "channel.cloud_api.app_secret",
    label: "App Secret de la aplicación de Meta",
    help: "Firma los webhooks de Meta. Solo se comprueba el formato; la firma real se verifica con el primer evento.",
    probe: "format",
    maxLength: 128,
  },
  "channel.cloud_api.verify_token": {
    name: "channel.cloud_api.verify_token",
    label: "Verify token del webhook",
    help: "Cadena que Meta envía al verificar el webhook. Solo se comprueba el formato.",
    probe: "format",
    maxLength: 128,
  },
  // Clave de OpenRouter. Es la conexión preset `openrouter` (id "openrouter": su secreto es
  // aiConnectionSecretName("openrouter")). La prueba es listModels + probeModel (apps/web/src/lib/ai/probe.ts).
  "ai.openrouter.api_key": {
    name: "ai.openrouter.api_key",
    label: "Clave de OpenRouter",
    help: "La prueba lista los modelos y hace una llamada mínima con uno. Se guarda cifrada.",
    probe: "remote",
    maxLength: 256,
  },
  "ai.anthropic.api_key": {
    name: "ai.anthropic.api_key",
    label: "Clave de la API de Anthropic",
    help: "La prueba pide la lista de modelos con la clave (una llamada mínima).",
    probe: "remote",
    maxLength: 256,
  },
  "ai.deepseek.api_key": {
    name: "ai.deepseek.api_key",
    label: "Clave de DeepSeek",
    help: "La prueba lista los modelos de DeepSeek y hace una llamada mínima con uno. Se guarda cifrada.",
    probe: "remote",
    maxLength: 256,
  },
  "ai.openai.api_key": {
    name: "ai.openai.api_key",
    label: "Clave de OpenAI",
    help: "La prueba lista los modelos de OpenAI y hace una llamada mínima con uno. Se guarda cifrada.",
    probe: "remote",
    maxLength: 256,
  },
  "ai.personalizado.api_key": {
    name: "ai.personalizado.api_key",
    label: "Clave del proveedor personalizado (compatible con OpenAI)",
    help: "Necesita la URL base del proveedor para llamarlo; al guardarla desde el terminal no se conoce, así que solo se comprueba el formato. La prueba real se hace con pnpm agentes proveedores probar <id>.",
    probe: "remote",
    maxLength: 256,
  },
};

/** Secretos de clave de IA (preset -> nombre). Los de `ai.<preset>.api_key` salen de aquí. */
export const AI_KEY_SECRET_NAMES = [
  "ai.openrouter.api_key",
  "ai.deepseek.api_key",
  "ai.openai.api_key",
  "ai.personalizado.api_key",
] as const;

export function isSecretName(value: unknown): value is SecretName {
  return typeof value === "string" && (SECRET_NAMES as readonly string[]).includes(value);
}
