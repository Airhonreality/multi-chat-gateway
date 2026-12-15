import { SECRET_DEFINITIONS, type SecretName } from "./catalog";
import { AI_PRESETS } from "../../app/ajustes/ia/profiles";
import { probeAccess } from "../ai/probe";

/*
 * Pruebas "probar" de los secretos antes de guardarlos (docs/06, sección 3.2 paso 5).
 *
 * - Formato: siempre. Se comprueba longitud y forma sin llamar a nadie.
 * - Remota: llamada mínima al proveedor con el `fetch` inyectado. Sin `fetch` real no hay llamada.
 * - Doble de prueba: SOLO si `SECRET_PROBE_DOUBLE=1` y `NODE_ENV` no es `production`. Sustituye la
 *   llamada remota por una respuesta fija (rechaza los valores que contienen "rechazar"). Sirve
 *   para las pruebas E2E, que no tienen cuentas externas. En producción la variable se ignora.
 *
 * Los mensajes nunca incluyen el valor probado.
 */

export type ProbeResult = { ok: true; detail: string } | { ok: false; reason: string };

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export interface ProbeInput {
  name: SecretName;
  value: string;
  /** Identificador del número de WhatsApp (phone_number_id), si ya existe el canal. */
  channelExternalId?: string | undefined;
}

export interface SecretProbes {
  check(input: ProbeInput): Promise<ProbeResult>;
  /** true si la prueba remota es un doble (nunca en producción). */
  readonly doubled: boolean;
}

export const GRAPH_BASE_URL = "https://graph.facebook.com/v21.0";
export const ANTHROPIC_BASE_URL = "https://api.anthropic.com";

const NO_SPACES = /^\S+$/;

function formatCheck(name: SecretName, value: string): ProbeResult | null {
  const def = SECRET_DEFINITIONS[name];
  if (value.length === 0) return { ok: false, reason: "El valor está vacío." };
  if (value.length > def.maxLength) return { ok: false, reason: `Demasiado largo (máximo ${def.maxLength} caracteres).` };
  if (name === "channel.cloud_api.app_secret" || name === "channel.cloud_api.verify_token") {
    if (!NO_SPACES.test(value)) return { ok: false, reason: "No puede contener espacios." };
    if (value.length < 8) return { ok: false, reason: "Demasiado corto para ser un secreto de Meta." };
    return { ok: true, detail: "Formato válido. Meta no se ha llamado: la comprobación real llega con el primer evento." };
  }
  if (name === "ai.anthropic.api_key" || name === "ai.openrouter.api_key") {
    if (!NO_SPACES.test(value) || value.length < 20) return { ok: false, reason: "No tiene forma de clave de API." };
  }
  if (name === "channel.cloud_api.access_token" && (!NO_SPACES.test(value) || value.length < 20)) {
    return { ok: false, reason: "No tiene forma de token de acceso." };
  }
  return null;
}

async function remoteCheck(fetchImpl: FetchLike, input: ProbeInput): Promise<ProbeResult> {
  try {
    if (input.name === "ai.openrouter.api_key") {
      // Listar modelos no valida la clave en OpenRouter: la comprobación real es probeModel (probeAccess).
      const probe = await probeAccess({ baseUrl: AI_PRESETS.openrouter.baseUrl, apiKey: input.value, timeoutMs: 15_000, fetch: fetchImpl });
      return probe.ok ? { ok: true, detail: `OpenRouter aceptó la clave. Modelo de prueba: ${probe.model}.` } : { ok: false, reason: probe.reason };
    }
    if (input.name === "ai.anthropic.api_key") {
      const res = await fetchImpl(`${ANTHROPIC_BASE_URL}/v1/models?limit=1`, {
        headers: { "x-api-key": input.value, "anthropic-version": "2023-06-01" },
      });
      if (res.ok) return { ok: true, detail: "Anthropic aceptó la clave." };
      if (res.status === 401 || res.status === 403) return { ok: false, reason: "Anthropic rechazó la clave." };
      return { ok: false, reason: `Anthropic no pudo comprobar la clave (HTTP ${res.status}).` };
    }
    // Token de Cloud API: con número, consulta el número; sin número, consulta el usuario del token.
    const path = input.channelExternalId
      ? `${encodeURIComponent(input.channelExternalId)}?fields=id,display_phone_number`
      : "me?fields=id";
    const res = await fetchImpl(`${GRAPH_BASE_URL}/${path}`, { headers: { authorization: `Bearer ${input.value}` } });
    if (res.ok) return { ok: true, detail: "Meta aceptó el token." };
    if (res.status === 401 || res.status === 403) return { ok: false, reason: "Meta rechazó el token." };
    return { ok: false, reason: `Meta no pudo comprobar el token (HTTP ${res.status}).` };
  } catch {
    return { ok: false, reason: "No se pudo contactar con el proveedor. Inténtalo de nuevo." };
  }
}

export function createSecretProbes(options: { fetch: FetchLike; double?: boolean }): SecretProbes {
  const doubled = options.double === true;
  return {
    doubled,
    async check(input) {
      const format = formatCheck(input.name, input.value);
      if (format && !format.ok) return format;
      if (SECRET_DEFINITIONS[input.name].probe === "format") return format ?? { ok: true, detail: "Formato válido." };
      if (doubled) {
        if (input.value.includes("rechazar")) return { ok: false, reason: "Rechazado por el doble de prueba." };
        return { ok: true, detail: "Doble de prueba: aceptado. No se llamó a ningún proveedor." };
      }
      return remoteCheck(options.fetch, input);
    },
  };
}

/** Decide si el doble está activo a partir del entorno. En producción no se activa nunca. */
export function probeDoubleEnabled(env: { NODE_ENV?: string | undefined; SECRET_PROBE_DOUBLE?: string | undefined }): boolean {
  return env.NODE_ENV !== "production" && env.SECRET_PROBE_DOUBLE === "1";
}

/** Sondas para la aplicación: `fetch` global salvo que se inyecte otro (pruebas). */
export function secretProbesFromEnv(
  env: { NODE_ENV?: string | undefined; SECRET_PROBE_DOUBLE?: string | undefined },
  fetchImpl: FetchLike = (url, init) => fetch(url, init),
): SecretProbes {
  return createSecretProbes({ fetch: fetchImpl, double: probeDoubleEnabled(env) });
}
