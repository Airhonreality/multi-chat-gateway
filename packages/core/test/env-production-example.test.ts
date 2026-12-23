import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { loadEnv } from "../src/env";

/* E12: .env.production.example debe cubrir lo que env.ts exige en live, no contener secretos y
   no permitir DATA_MODE=mock en producción. */

const raw = readFileSync(new URL("../../../.env.production.example", import.meta.url), "utf8");

function parseEnvFile(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split("\n")) {
    if (line.trim() === "" || line.trimStart().startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq < 0) continue;
    out[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
  }
  return out;
}

const example = parseEnvFile(raw);

/** Variables que env.ts (liveEnv) exige en DATA_MODE=live. */
const LIVE_REQUIRED = [
  "DATABASE_URL",
  "ENCRYPTION_MASTER_KEY",
  "AUTH_SECRET",
  "INNGEST_SIGNING_KEY",
  "INNGEST_EVENT_KEY",
  "ABLY_API_KEY",
  "ABLY_PUBLIC_KEY",
  "ABLY_SECRET",
] as const;

/** Claves cuyo valor nunca debe escribirse en el archivo. */
const SECRET_KEYS = [
  ...LIVE_REQUIRED,
  "SETUP_TOKEN",
  "SENTRY_DSN",
  "LANGFUSE_PUBLIC_KEY",
  "LANGFUSE_SECRET_KEY",
  "WHATSAPP_APP_SECRET",
  "WHATSAPP_VERIFY_TOKEN",
] as const;

/** Valores no vacíos permitidos: modo fijo de producción y placeholders obvios. */
const FIXED_VALUES: Record<string, string> = {
  NODE_ENV: "production",
  DATA_MODE: "live",
  DB_DRIVER: "postgres",
  CHANNEL_MODE: "real",
  APP_URL: "https://TU-INSTANCIA.example.com",
  LOG_LEVEL: "info",
};

describe("plantilla .env.production.example", () => {
  it("declara todas las variables que env.ts exige en live", () => {
    for (const key of LIVE_REQUIRED) {
      expect(example, key).toHaveProperty(key);
    }
  });

  it("no contiene valores en claves secretas", () => {
    for (const key of SECRET_KEYS) {
      expect(example[key] ?? "", key).toBe("");
    }
  });

  it("solo fija los valores de modo y los placeholders obvios", () => {
    for (const [key, value] of Object.entries(example)) {
      if (value === "") continue;
      expect(FIXED_VALUES, key).toHaveProperty(key);
      expect(value, key).toBe(FIXED_VALUES[key]);
    }
  });

  it("no define MOCK_SCENARIO", () => {
    expect(example).not.toHaveProperty("MOCK_SCENARIO");
  });

  it("con valores rellenos, arranca en live con NODE_ENV=production", () => {
    const filled: Record<string, string> = { ...example };
    for (const key of LIVE_REQUIRED) {
      filled[key] = filled[key] || `valor-de-prueba-${key.toLowerCase()}`;
    }
    const env = loadEnv(filled);
    expect(env.mode).toBe("live");
    expect([...env.required].sort()).toEqual([...LIVE_REQUIRED].sort());
  });

  it("sin rellenar las claves obligatorias, el arranque falla", () => {
    expect(() => loadEnv({ ...example })).toThrow(/DATA_MODE=live requiere variables de nivel 0/);
  });

  it("DATA_MODE=mock con NODE_ENV=production se rechaza aunque el resto esté completo", () => {
    const filled: Record<string, string> = { ...example, DATA_MODE: "mock" };
    for (const key of LIVE_REQUIRED) filled[key] = filled[key] || "valor-de-prueba";
    expect(() => loadEnv(filled)).toThrow(/DATA_MODE=mock no está permitido en NODE_ENV=production/);
  });
});
