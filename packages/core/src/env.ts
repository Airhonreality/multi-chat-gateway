import { z } from "zod";

/* ------------------------------------------------------------------ */
/*  Nivel 0 — variables de entorno obligatorias (arranque)            */
/* ------------------------------------------------------------------ */

const baseEnv = z.object({
  NODE_ENV: z.enum(["development", "production", "test"]),
  DATA_MODE: z.enum(["mock", "live"]),
  CHANNEL_MODE: z.enum(["simulated", "real"]),
  APP_URL: z.string().url(),
});

const mockEnv = z.object({}).strict();

const liveEnv = z.object({
  DATABASE_URL: z.string().min(1),
  ENCRYPTION_MASTER_KEY: z.string().min(1),
  AUTH_SECRET: z.string().min(1),
  INNGEST_SIGNING_KEY: z.string().min(1),
  INNGEST_EVENT_KEY: z.string().min(1),
  ABLY_API_KEY: z.string().min(1),
  ABLY_PUBLIC_KEY: z.string().min(1),
  ABLY_SECRET: z.string().min(1),
});

/**
 * Valida el nivel 0 al arrancar.
 *
 * Reglas de negocio:
 * - DATA_MODE=mock + NODE_ENV=production → el arranque FALLA.
 * - DATA_MODE=live requiere todas las variables de nivel 0.
 * - Los valores inválidos hacen fallar el arranque con un mensaje accionable.
 */
export function loadEnv(raw: Record<string, string | undefined> = process.env) {
  const base = baseEnv.safeParse(raw);
  if (!base.success) {
    throw new Error(
      `[env] variables de nivel 0 inválidas:\n${base.error.issues
        .map((i) => `- ${i.path.join(".")}: ${i.message}`)
        .join("\n")}`,
    );
  }

  const { DATA_MODE, NODE_ENV } = base.data;

  if (DATA_MODE === "mock" && NODE_ENV === "production") {
    throw new Error(
      "[env] DATA_MODE=mock no está permitido en NODE_ENV=production. " +
        "Usa DATA_MODE=live en producción.",
    );
  }

  if (DATA_MODE === "mock") {
    return {
      mode: "mock" as const,
      data: { ...base.data, ...mockEnv.parse({}) },
      required: [],
    };
  }

  const live = liveEnv.safeParse(raw);
  if (!live.success) {
    throw new Error(
      `[env] DATA_MODE=live requiere variables de nivel 0 faltantes o inválidas:\n${live.error.issues
        .map((i) => `- ${i.path.join(".")}: ${i.message}`)
        .join("\n")}`,
    );
  }

  return {
    mode: "live" as const,
    data: { ...base.data, ...live.data },
    required: Object.keys(live.data),
  };
}

export type EnvMode = "mock" | "live";
export type EnvData = ReturnType<typeof loadEnv>["data"];

/**
 * Carga estricta: lanza si algo falta. Usar en el punto de entrada de la app.
 */
export function requireEnv() {
  return loadEnv();
}
