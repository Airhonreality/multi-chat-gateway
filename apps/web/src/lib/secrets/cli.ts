import { isSecretName, SECRET_NAMES, type SecretName } from "./catalog";
import { AI_PRESETS, aiConnectionSecretName, type AiConnection } from "../../app/ajustes/ia/profiles";

/*
 * Lógica pura del comando `pnpm secrets:set` (scripts/secrets-set.ts). Sin E/S ni base de datos: así
 * se prueba. Reglas: la clave nunca viene como argumento, nunca se imprime y los errores no repiten
 * ningún argumento (un argumento mal puesto puede ser la propia clave).
 */

export const SECRETS_SET_USAGE = [
  "Uso: pnpm secrets:set <nombre> [--stdin]",
  "  <nombre>   Nombre del secreto en el catálogo (p. ej. ai.openrouter.api_key).",
  "  Sin --stdin, la clave se pide en la terminal sin eco.",
  "  --stdin    Lee la clave de la entrada estándar (una línea). Ejemplo: printf '%s' \"$CLAVE\" | pnpm secrets:set ai.openrouter.api_key --stdin",
  "La clave nunca se pasa como argumento de la línea de comandos.",
].join("\n");

export type ParsedSecretsSet =
  | { kind: "help" }
  | { kind: "run"; name: SecretName; fromStdin: boolean }
  | { kind: "error"; message: string };

export function parseSecretsSetArgs(argv: readonly string[]): ParsedSecretsSet {
  if (argv.includes("--help") || argv.includes("-h")) return { kind: "help" };
  const fromStdin = argv.includes("--stdin");
  // Cualquier opción que no sea --stdin se rechaza sin repetirla: puede llevar la clave (p. ej. --key=...).
  if (argv.some((arg) => arg.startsWith("-") && arg !== "--stdin")) {
    return { kind: "error", message: "Opción no reconocida. La clave no se pasa como argumento; se pide oculta o con --stdin." };
  }
  const positional = argv.filter((arg) => !arg.startsWith("-"));
  if (positional.length === 0) return { kind: "error", message: "Falta el nombre del secreto.\n" + SECRETS_SET_USAGE };
  if (positional.length > 1) {
    return { kind: "error", message: "Pasa un solo nombre de secreto. La clave no va en la línea de comandos: se pide oculta o con --stdin." };
  }
  const name = positional[0] as string;
  if (!isSecretName(name)) {
    // No se repite el argumento: si es una clave mal colocada, no debe aparecer en la salida.
    return { kind: "error", message: `Nombre de secreto desconocido. Nombres válidos: ${SECRET_NAMES.join(", ")}.` };
  }
  return { kind: "run", name, fromStdin };
}

export const MAX_SECRET_INPUT_LENGTH = 4096;

/** Valor leído de la entrada: quita el salto de línea final y los espacios de los extremos. */
export function secretValueFromInput(text: string): { ok: true; value: string } | { ok: false; message: string } {
  const value = text.replace(/\r?\n$/, "").trim();
  if (value.length === 0) return { ok: false, message: "El valor está vacío. No se ha guardado nada." };
  if (value.length > MAX_SECRET_INPUT_LENGTH) return { ok: false, message: "El valor es demasiado largo. No se ha guardado nada." };
  return { ok: true, value };
}

export type SecretsSetOutcome =
  | { ok: true; fingerprint: string; keyVersion: number; replaced: boolean; detail: string }
  | { ok: false; reason: string };

/** Resumen para la terminal: solo huella, versión y resultado. Nunca el valor. */
export function summarizeSecretsSet(name: SecretName, outcome: SecretsSetOutcome): string {
  if (!outcome.ok) return `No guardado (${name}): ${outcome.reason}`;
  const action = outcome.replaced ? "rotado" : "guardado";
  return [
    `Secreto ${name} ${action} (cifrado).`,
    `Huella: ${outcome.fingerprint}. Versión de clave: ${outcome.keyVersion}.`,
    outcome.detail,
  ].join("\n");
}

export const OPENROUTER_CONNECTION_ID = "openrouter";

/**
 * Asegura que existe la conexión preset de OpenRouter, enlazada a `ai.openrouter.api_key`. Si ya
 * existe, no cambia nada (la rotación de la clave es solo del secreto).
 */
export function ensureOpenRouterConnection(connections: AiConnection[], now: Date): { connections: AiConnection[]; added: boolean } {
  if (connections.some((c) => c.id === OPENROUTER_CONNECTION_ID)) return { connections, added: false };
  const connection: AiConnection = {
    id: OPENROUTER_CONNECTION_ID,
    name: AI_PRESETS.openrouter.label,
    preset: "openrouter",
    baseUrl: AI_PRESETS.openrouter.baseUrl,
    secretName: aiConnectionSecretName(OPENROUTER_CONNECTION_ID),
    createdAt: now.toISOString(),
  };
  return { connections: [...connections, connection], added: true };
}
