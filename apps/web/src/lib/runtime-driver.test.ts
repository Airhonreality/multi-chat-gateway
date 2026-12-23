import { describe, expect, it } from "vitest";
import { assertRuntimeConfig } from "./runtime";

/* Arranque en live: DB_DRIVER debe estar fijado (la presencia de DATABASE_URL no lo decide). El entorno
   se pasa como argumento, así que VITEST no aparece y la regla de producción aplica. */

const LIVE_BASE: Record<string, string> = {
  NODE_ENV: "development",
  DATA_MODE: "live",
  CHANNEL_MODE: "real",
  APP_URL: "http://localhost:3000",
  DATABASE_URL: "postgres://usuario-falso:clave-falsa@host-falso/base-falsa",
  ENCRYPTION_MASTER_KEY: "prueba-no-real",
  AUTH_SECRET: "prueba-no-real",
  INNGEST_SIGNING_KEY: "prueba-no-real",
  INNGEST_EVENT_KEY: "prueba-no-real",
  ABLY_API_KEY: "prueba-no-real",
  ABLY_PUBLIC_KEY: "prueba-no-real",
  ABLY_SECRET: "prueba-no-real",
};

describe("assertRuntimeConfig: driver de base en live", () => {
  it("live sin DB_DRIVER falla al arrancar y lo nombra, aunque haya DATABASE_URL", () => {
    expect(() => assertRuntimeConfig({ ...LIVE_BASE })).toThrow(/DB_DRIVER no está definido/);
  });

  it("live con DB_DRIVER=postgres o pglite arranca", () => {
    expect(() => assertRuntimeConfig({ ...LIVE_BASE, DB_DRIVER: "postgres" })).not.toThrow();
    expect(() => assertRuntimeConfig({ ...LIVE_BASE, DB_DRIVER: "pglite", PGLITE_DATA_DIR: "./.pglite" })).not.toThrow();
  });

  it("mock no exige DB_DRIVER", () => {
    expect(() =>
      assertRuntimeConfig({ NODE_ENV: "development", DATA_MODE: "mock", CHANNEL_MODE: "simulated", APP_URL: "http://localhost:3000" }),
    ).not.toThrow();
  });
});
