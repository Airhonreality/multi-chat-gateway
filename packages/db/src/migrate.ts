import { migrate } from "drizzle-orm/pglite/migrator";
import path from "node:path";
import type { Db } from "./connection";

/** Carpeta con las migraciones SQL (0000_init.sql, 0001_rls_tenant_isolation.sql, ...). */
export const MIGRATIONS_FOLDER = path.join(__dirname, "..", "drizzle");

/** Aplica las migraciones pendientes. Idempotente: el journal de drizzle registra las aplicadas. */
export async function migrateDatabase(db: Db): Promise<void> {
  await migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
}
