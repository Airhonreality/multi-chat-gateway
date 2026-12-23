import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { resolveDbDriver, type DbEnv } from "../src/connection";

const URL_POSTGRES = "postgres://x/y";

describe("selección de driver", () => {
  it("en pruebas (VITEST) usa PGlite aunque haya DATABASE_URL", () => {
    expect(resolveDbDriver({ VITEST: "true", DATABASE_URL: URL_POSTGRES } as DbEnv)).toBe("pglite");
    expect(resolveDbDriver({ NODE_ENV: "test", DATABASE_URL: URL_POSTGRES } as DbEnv)).toBe("pglite");
  });

  it("DB_DRIVER explícito gana sobre el resto", () => {
    expect(resolveDbDriver({ DB_DRIVER: "postgres" } as DbEnv)).toBe("postgres");
    expect(resolveDbDriver({ DB_DRIVER: "pglite", DATABASE_URL: URL_POSTGRES } as DbEnv)).toBe("pglite");
    expect(resolveDbDriver({ DB_DRIVER: " postgres ", NODE_ENV: "production" } as DbEnv)).toBe("postgres");
  });

  it("un DB_DRIVER desconocido falla con un mensaje claro", () => {
    expect(() => resolveDbDriver({ DB_DRIVER: "mysql" } as DbEnv)).toThrow(/DB_DRIVER desconocido/);
  });

  it("fuera de pruebas, DATABASE_URL no elige el driver: sin DB_DRIVER falla", () => {
    expect(() => resolveDbDriver({ NODE_ENV: "development", DATABASE_URL: URL_POSTGRES } as DbEnv)).toThrow(
      /DB_DRIVER no está definido/,
    );
    expect(() => resolveDbDriver({ NODE_ENV: "production" } as DbEnv)).toThrow(/DB_DRIVER no está definido/);
  });

  it("fuera de pruebas, un DB_DRIVER vacío o en blanco no cuenta como fijado", () => {
    expect(() => resolveDbDriver({ NODE_ENV: "development", DB_DRIVER: "", DATABASE_URL: URL_POSTGRES } as DbEnv)).toThrow(
      /DB_DRIVER no está definido/,
    );
    expect(() => resolveDbDriver({ NODE_ENV: "development", DB_DRIVER: "   " } as DbEnv)).toThrow(/DB_DRIVER no está definido/);
  });

  it("las plantillas de entorno fijan DB_DRIVER con un valor válido", () => {
    for (const file of [".env.example", ".env.production.example"]) {
      const text = readFileSync(new URL(`../../../${file}`, import.meta.url), "utf8");
      expect(text, file).toMatch(/^DB_DRIVER=(postgres|pglite)$/m);
    }
  });
});
