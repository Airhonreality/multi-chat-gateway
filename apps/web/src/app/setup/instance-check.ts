import { Buffer } from "node:buffer";
import { loadEnv } from "@agency/core";

/**
 * Comprobación de nivel 0 para una instancia (E12, docs/06 sección 3.2 paso 1 y docs/deploy/checklist.md).
 *
 * Usa `loadEnv` de `packages/core/src/env.ts` como fuente de verdad de las variables obligatorias en
 * `live`, y añade las comprobaciones que env.ts todavía no hace (clave de 32 bytes, URL HTTPS, formato
 * de DATABASE_URL). Nunca devuelve ni imprime valores: solo nombres y motivos.
 *
 * Lo usan la página /setup y el comando `pnpm setup:instance`. No llama a ningún servicio externo.
 */

export type EnvInput = Readonly<Record<string, string | undefined>>;

export interface Level0Issue {
  readonly name: string;
  readonly kind: "missing" | "invalid";
  readonly detail: string;
}

export interface Level0Result {
  readonly ok: boolean;
  readonly issues: readonly Level0Issue[];
}

/** APP_URL de sustitución para que loadEnv revise el resto de variables aunque APP_URL falte o sea inválida. */
const PLACEHOLDER_APP_URL = "https://placeholder.invalid";

function isHttpsUrl(value: string): boolean {
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
}

function isValidUrl(value: string): boolean {
  try {
    new URL(value);
    return true;
  } catch {
    return false;
  }
}

/** Clave maestra: base64 canónico que decodifica a exactamente 32 bytes (AES-256). */
export function isMasterKey(value: string): boolean {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(value)) return false;
  return Buffer.from(value, "base64").length === 32;
}

/** Extrae `- NOMBRE: mensaje` de los errores que lanza loadEnv. */
function parseLoadEnvMessage(message: string): Array<{ name: string; message: string }> {
  const out: Array<{ name: string; message: string }> = [];
  for (const line of message.split("\n")) {
    const match = /^- ([A-Z0-9_]+): (.*)$/.exec(line.trim());
    if (match) out.push({ name: match[1]!, message: match[2]! });
  }
  return out;
}

function translateZodMessage(message: string): string {
  if (/Invalid URL/i.test(message)) return "no es una URL válida";
  return "formato no válido";
}

export function checkLevel0(raw: EnvInput): Level0Result {
  const issues: Level0Issue[] = [];
  const seen = new Set<string>();
  const push = (issue: Level0Issue) => {
    if (seen.has(issue.name)) return;
    seen.add(issue.name);
    issues.push(issue);
  };

  // La instalación es producción en modo live: estos tres valores son fijos (ver .env.production.example).
  const candidate: Record<string, string | undefined> = {
    ...raw,
    NODE_ENV: "production",
    DATA_MODE: "live",
    CHANNEL_MODE: "real",
  };

  if (!raw.APP_URL) {
    push({ name: "APP_URL", kind: "missing", detail: "falta" });
    candidate.APP_URL = PLACEHOLDER_APP_URL;
  } else if (!isValidUrl(raw.APP_URL)) {
    candidate.APP_URL = PLACEHOLDER_APP_URL;
  }

  try {
    loadEnv(candidate);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    for (const item of parseLoadEnvMessage(message)) {
      if (!raw[item.name]) push({ name: item.name, kind: "missing", detail: "falta" });
      else push({ name: item.name, kind: "invalid", detail: translateZodMessage(item.message) });
    }
  }

  if (raw.APP_URL && !isHttpsUrl(raw.APP_URL)) {
    push({ name: "APP_URL", kind: "invalid", detail: "debe ser una URL HTTPS, ver docs/06 paso 1" });
  }
  if (raw.DATABASE_URL && !/^postgres(ql)?:\/\//.test(raw.DATABASE_URL)) {
    push({ name: "DATABASE_URL", kind: "invalid", detail: "debe empezar por postgres:// o postgresql://" });
  }
  if (raw.ENCRYPTION_MASTER_KEY && !isMasterKey(raw.ENCRYPTION_MASTER_KEY)) {
    push({
      name: "ENCRYPTION_MASTER_KEY",
      kind: "invalid",
      detail: "debe ser base64 de 32 bytes; generar con pnpm setup:keys u openssl rand -base64 32",
    });
  }

  return { ok: issues.length === 0, issues };
}

export interface HolderStep {
  readonly id: string;
  readonly title: string;
  /** Variables de entorno que el asistente comprueba para dar el paso por hecho. Vacío: paso manual. */
  readonly envVars: readonly string[];
}

/** Pasos del titular (cuentas, decisiones y valores). Referencia: docs/deploy/checklist.md, secciones 0 a 7. */
export const HOLDER_STEPS: readonly HolderStep[] = [
  {
    id: "vercel",
    title: "Cuenta de Vercel (verificar términos del plan) e importar el fork con directorio raíz apps/web",
    envVars: [],
  },
  {
    id: "neon",
    title: "Base de datos en Neon de la cuenta del cliente; DATABASE_URL con sslmode=require",
    envVars: ["DATABASE_URL"],
  },
  {
    id: "dominio",
    title: "Dominio propio con HTTPS; APP_URL debe coincidir con él",
    envVars: ["APP_URL"],
  },
  {
    id: "clave-maestra",
    title: "Guardar ENCRYPTION_MASTER_KEY en un gestor de contraseñas antes de cargarla en Vercel",
    envVars: [],
  },
  {
    id: "inngest",
    title: "Cuenta de Inngest del cliente; INNGEST_SIGNING_KEY e INNGEST_EVENT_KEY",
    envVars: ["INNGEST_SIGNING_KEY", "INNGEST_EVENT_KEY"],
  },
  {
    id: "ably",
    title: "Ably: decisión pendiente (docs/decisions/e6-jobs-realtime.md §9). Claves exigidas por env.ts en live",
    envVars: ["ABLY_API_KEY", "ABLY_PUBLIC_KEY", "ABLY_SECRET"],
  },
  {
    id: "meta",
    title: "Meta for Developers: app de WhatsApp y número de prueba. App Secret y verify token se guardan en /canales (no son variables de Vercel)",
    envVars: [],
  },
  {
    id: "llm",
    title: "Proveedor de IA y su clave, guardada en la UI de secretos (no es variable de Vercel)",
    envVars: [],
  },
  {
    id: "usuarios",
    title: "Alta de usuarios y membresías: decisión pendiente. Sin alta nadie puede entrar en live",
    envVars: [],
  },
  {
    id: "setup-token",
    title: "Retirar SETUP_TOKEN de Vercel al terminar la instalación",
    envVars: [],
  },
];

/** Estado de un paso del titular a partir de las variables presentes y válidas. */
export function holderStepStatus(step: HolderStep, raw: EnvInput, issues: readonly Level0Issue[]): "listo" | "pendiente" | "manual" {
  if (step.envVars.length === 0) return "manual";
  const bad = new Set(issues.map((issue) => issue.name));
  return step.envVars.every((name) => Boolean(raw[name]) && !bad.has(name)) ? "listo" : "pendiente";
}
