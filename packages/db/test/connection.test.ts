import { describe, expect, it } from "vitest";
import { resolveDbDriver, type DbEnv } from "../src/connection";

describe("selección de driver", () => {
  it("en pruebas (VITEST) usa PGlite aunque haya DATABASE_URL", () => {
    expect(resolveDbDriver({ VITEST: "true", DATABASE_URL: "postgres://x/y" } as DbEnv)).toBe("pglite");
  });

  it("DB_DRIVER explícito gana sobre el resto", () => {
    expect(resolveDbDriver({ DB_DRIVER: "postgres" } as DbEnv)).toBe("postgres");
    expect(resolveDbDriver({ DB_DRIVER: "pglite", DATABASE_URL: "postgres://x/y" } as DbEnv)).toBe("pglite");
  });

  it("un DB_DRIVER desconocido falla con un mensaje claro", () => {
    expect(() => resolveDbDriver({ DB_DRIVER: "mysql" } as DbEnv)).toThrow(/DB_DRIVER desconocido/);
  });

  it("fuera de pruebas: Postgres si hay DATABASE_URL, PGlite si no", () => {
    expect(resolveDbDriver({ NODE_ENV: "development", DATABASE_URL: "postgres://x/y" } as DbEnv)).toBe("postgres");
    expect(resolveDbDriver({ NODE_ENV: "development" } as DbEnv)).toBe("pglite");
  });
});
