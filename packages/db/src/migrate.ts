import { existsSync } from "node:fs";
import path from "node:path";
import { migrate as migratePglite } from "drizzle-orm/pglite/migrator";
import { migrate as migratePostgres } from "drizzle-orm/postgres-js/migrator";
import type { Db, DbClient, DbEnv } from "./connection";

/** Fichero que identifica una carpeta de migraciones de drizzle. */
const JOURNAL = path.join("meta", "_journal.json");

function isMigrationsFolder(dir: string): boolean {
  return existsSync(path.join(dir, JOURNAL));
}

/**
 * Carpeta de migraciones (0000_init.sql, 0001_..., meta/_journal.json). Sin `__dirname`, porque en el
 * bundle de Next no apunta al paquete. Orden de resolución:
 *   1. `MIGRATIONS_DIR` (ruta absoluta o relativa al directorio de trabajo). Si no tiene journal, falla.
 *   2. La carpeta `drizzle` del paquete @agency/db, localizada con require.resolve del propio paquete.
 *   3. Búsqueda hacia arriba desde el directorio de trabajo: `<dir>/packages/db/drizzle` o `<dir>/drizzle`.
 * Si ninguna existe, lanza un error con las rutas probadas.
 */
export function resolveMigrationsFolder(env: DbEnv = process.env, cwd: string = process.cwd()): string {
  const explicit = env.MIGRATIONS_DIR?.trim();
  if (explicit) {
    const dir = path.resolve(cwd, explicit);
    if (!isMigrationsFolder(dir)) throw new Error(`MIGRATIONS_DIR no contiene ${JOURNAL}: ${dir}`);
    return dir;
  }

  const tried: string[] = [];
  const fromPackage = packageMigrationsFolder();
  if (fromPackage) {
    tried.push(fromPackage);
    if (isMigrationsFolder(fromPackage)) return fromPackage;
  }
  for (let dir = path.resolve(cwd); ; dir = path.dirname(dir)) {
    for (const candidate of [path.join(dir, "packages", "db", "drizzle"), path.join(dir, "drizzle")]) {
      tried.push(candidate);
      if (isMigrationsFolder(candidate)) return candidate;
    }
    if (path.dirname(dir) === dir) break;
  }
  throw new Error(`No se encontraron migraciones de @agency/db. Define MIGRATIONS_DIR. Rutas probadas:\n${tried.join("\n")}`);
}

/** Carpeta `drizzle` del paquete, a partir de la ubicación resuelta de su punto de entrada. */
function packageMigrationsFolder(): string | null {
  try {
    // El punto de entrada es src/index.ts; el paquete es su carpeta padre.
    const entry = require.resolve("@agency/db");
    return path.resolve(path.dirname(entry), "..", "drizzle");
  } catch {
    return null;
  }
}

export interface MigrateOptions {
  /** Carpeta explícita; si se omite, se usa resolveMigrationsFolder(). */
  migrationsFolder?: string;
}

/**
 * Aplica las migraciones pendientes con el driver de la conexión. Idempotente: el journal de
 * drizzle registra las aplicadas. Debe usar la conexión de servicio (superusuario o dueño).
 * Compatibilidad: un `Db` sin envoltorio (llamadores previos a E5 live, sobre PGlite) se trata como PGlite.
 */
export async function migrateDatabase(client: DbClient | Db, options: MigrateOptions = {}): Promise<void> {
  const migrationsFolder = options.migrationsFolder ?? resolveMigrationsFolder();
  if (!("db" in client)) {
    await migratePglite(client as Parameters<typeof migratePglite>[0], { migrationsFolder });
    return;
  }
  if (client.driver === "pglite") {
    await migratePglite(client.db as Parameters<typeof migratePglite>[0], { migrationsFolder });
    return;
  }
  await migratePostgres(client.db as Parameters<typeof migratePostgres>[0], { migrationsFolder });
}
