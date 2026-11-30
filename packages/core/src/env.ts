import { z } from "zod";

/* ------------------------------------------------------------------ */
/*  Nivel 0 — variables de entorno obligatorias (arranque)            */
/* ------------------------------------------------------------------ */

/** Importe en USD con hasta 6 decimales, mayor que cero. Cadena vacía = no definido. */
const usdAmount = z.preprocess(
  (value) => (value === "" ? undefined : value),
  z
    .string()
    .refine((value) => usdToMicro(value) !== null && usdToMicro(value)! > BigInt(0), "debe ser un importe en USD mayor que 0, p. ej. 5")
    .optional(),
);

const baseEnv = z.object({
  NODE_ENV: z.enum(["development", "production", "test"]),
  DATA_MODE: z.enum(["mock", "live"]),
  CHANNEL_MODE: z.enum(["simulated", "real"]),
  APP_URL: z.string().url(),
  /**
   * Límite diario de IA por defecto (docs/06, sección 2.3). Solo aplica si `app_settings` no tiene un
   * presupuesto guardado desde /ajustes/ia. Opcional.
   */
  AI_BUDGET_USD_DAILY: usdAmount,
});

/**
 * Convierte un importe en USD (texto, hasta 6 decimales) a micro-USD sin pasar por coma flotante.
 * Devuelve null si el texto no tiene ese formato.
 */
export function usdToMicro(value: string | undefined): bigint | null {
  if (value === undefined || !/^\d+(\.\d{1,6})?$/.test(value)) return null;
  const [whole = "0", fraction = ""] = value.split(".");
  return BigInt(whole) * BigInt(1_000_000) + BigInt((fraction + "000000").slice(0, 6));
}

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
