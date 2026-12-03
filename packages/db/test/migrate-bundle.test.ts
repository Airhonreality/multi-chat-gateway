import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { migrateDatabase, resolveMigrationsFolder } from "../src/migrate";
import { openDatabase } from "../src/connection";

/*
 * Migraciones bundle-safe (E6 §12): la carpeta no depende de __dirname ni del directorio de trabajo.
 * La prueba de fondo migra desde cero en un proceso hijo cuyo directorio de trabajo es un temporal,
 * distinto del paquete, como lo haría el servidor de Next.
 */

const PKG = realpathSync(path.resolve(__dirname, ".."));
const PKG_DRIZZLE = path.join(PKG, "drizzle");
/** Número de migraciones del journal (se lee, no se escribe a mano). */
const MIGRATION_COUNT = (JSON.parse(readFileSync(path.join(PKG_DRIZZLE, "meta", "_journal.json"), "utf8")) as { entries: unknown[] }).entries.length;
const TSX_CJS = createRequire(path.join(PKG, "package.json")).resolve("tsx/cjs");

/** Script del hijo: vive en un directorio temporal aparte, no en el directorio de trabajo. */
function childScript(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "agency-migrate-script-"));
  const file = path.join(dir, "migrate-child.cjs");
  writeFileSync(
    file,
    `
const { openDatabase } = require(process.env.AGENCY_CONNECTION);
const { migrateDatabase, resolveMigrationsFolder } = require(process.env.AGENCY_MIGRATE);
(async () => {
  const client = await openDatabase();
  const folder = resolveMigrationsFolder();
  await migrateDatabase(client);
  const applied = await client.pg.query("select count(*)::int as n from drizzle.__drizzle_migrations");
  const pending = await client.pg.query("select to_regclass('public.pending_receipts') is not null as ok");
  console.log(JSON.stringify({ folder, migrations: applied.rows[0].n, pendingTable: pending.rows[0].ok }));
  await client.close();
})().catch((error) => { console.error(error); process.exit(1); });
`,
  );
  return file;
}

/** Ejecuta la migración desde cero en un proceso hijo con el directorio de trabajo indicado. */
function migrateInChild(cwd: string, extraEnv: Record<string, string> = {}): { folder: string; migrations: number; pendingTable: boolean } {
  const env: Record<string, string | undefined> = { ...process.env, ...extraEnv, AGENCY_CONNECTION: path.join(PKG, "src/connection.ts"), AGENCY_MIGRATE: path.join(PKG, "src/migrate.ts") };
  if (!extraEnv.MIGRATIONS_DIR) delete env.MIGRATIONS_DIR;
  const out = execFileSync(process.execPath, ["--require", TSX_CJS, childScript()], { cwd, env, encoding: "utf8" });
  return JSON.parse(out.trim().split("\n").pop() ?? "{}");
}

describe("E6 §12: resolución de la carpeta de migraciones (bundle-safe)", () => {
  it("MIGRATIONS_DIR apunta a una carpeta con journal y gana sobre la ruta del paquete", () => {
    expect(resolveMigrationsFolder({ MIGRATIONS_DIR: PKG_DRIZZLE }, tmpdir())).toBe(PKG_DRIZZLE);
  });

  it("MIGRATIONS_DIR relativa se resuelve desde el directorio de trabajo indicado", () => {
    expect(resolveMigrationsFolder({ MIGRATIONS_DIR: "drizzle" }, PKG)).toBe(PKG_DRIZZLE);
  });

  it("MIGRATIONS_DIR sin journal falla con un mensaje que nombra la variable", () => {
    const empty = mkdtempSync(path.join(tmpdir(), "agency-migrate-empty-"));
    expect(() => resolveMigrationsFolder({ MIGRATIONS_DIR: empty }, tmpdir())).toThrow(/MIGRATIONS_DIR/);
  });

  it("sin variable, la carpeta se localiza desde el paquete aunque el directorio de trabajo sea otro", () => {
    expect(realpathSync(resolveMigrationsFolder({}, tmpdir()))).toBe(PKG_DRIZZLE);
  });

  it("migrateDatabase acepta la carpeta por parámetro", async () => {
    const client = await openDatabase();
    try {
      await migrateDatabase(client, { migrationsFolder: PKG_DRIZZLE });
      const res = await client.pg.query<{ n: number }>("select count(*)::int as n from drizzle.__drizzle_migrations");
      expect(res.rows[0]?.n).toBe(MIGRATION_COUNT);
    } finally {
      await client.close();
    }
  });

  it("migra desde cero desde un directorio de trabajo distinto al del paquete", () => {
    const workdir = mkdtempSync(path.join(tmpdir(), "agency-workdir-"));
    const result = migrateInChild(workdir);
    expect(realpathSync(result.folder)).toBe(PKG_DRIZZLE);
    expect(result).toMatchObject({ migrations: MIGRATION_COUNT, pendingTable: true });
  }, 120_000);

  it("migra desde cero con MIGRATIONS_DIR desde otro directorio de trabajo", () => {
    const workdir = mkdtempSync(path.join(tmpdir(), "agency-workdir-"));
    const result = migrateInChild(workdir, { MIGRATIONS_DIR: PKG_DRIZZLE });
    expect(result).toMatchObject({ migrations: MIGRATION_COUNT, pendingTable: true });
  }, 120_000);
});
