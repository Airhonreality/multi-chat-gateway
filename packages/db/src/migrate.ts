import { migrate as migratePglite } from "drizzle-orm/pglite/migrator";
import { migrate as migratePostgres } from "drizzle-orm/postgres-js/migrator";
import path from "node:path";
import type { Db, DbClient } from "./connection";

/** Carpeta con las migraciones SQL (0000_init.sql, 0001_rls_tenant_isolation.sql, ...). */
export const MIGRATIONS_FOLDER = path.join(__dirname, "..", "drizzle");

/**
 * Aplica las migraciones pendientes con el driver de la conexión. Idempotente: el journal de
 * drizzle registra las aplicadas. Debe usar la conexión de servicio (superusuario o dueño).
 * Compatibilidad: un `Db` sin envoltorio (llamadores previos a E5 live, sobre PGlite) se trata como PGlite.
 */
export async function migrateDatabase(client: DbClient | Db): Promise<void> {
  if (!("db" in client)) {
    await migratePglite(client as Parameters<typeof migratePglite>[0], { migrationsFolder: MIGRATIONS_FOLDER });
    return;
  }
  if (client.driver === "pglite") {
    await migratePglite(client.db as Parameters<typeof migratePglite>[0], { migrationsFolder: MIGRATIONS_FOLDER });
    return;
  }
  await migratePostgres(client.db as Parameters<typeof migratePostgres>[0], { migrationsFolder: MIGRATIONS_FOLDER });
}
