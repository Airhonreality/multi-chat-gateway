import { PGlite } from "@electric-sql/pglite";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import { sql } from "drizzle-orm";
import * as schema from "./schema";

export type Db = PgliteDatabase<typeof schema>;
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/**
 * Rol de aplicación sin superusuario y sin BYPASSRLS (creado en la migración de RLS).
 * Las consultas de negocio por organización se ejecutan con este rol dentro de
 * `withTenant`, así que RLS se aplica de verdad. Ver docs/decisions/e5-base-de-datos.md.
 */
export const TENANT_ROLE = "app_user";

/** Parámetro de sesión que lee la función `app_current_org()` de la migración de RLS. */
export const TENANT_SETTING = "app.organization_id";

export interface DbClient {
  readonly pg: PGlite;
  readonly db: Db;
  close(): Promise<void>;
}

/**
 * Abre PGlite. Sin `dataDir` la base vive en memoria (pruebas); con ruta, en disco.
 * La conexión es de superusuario: úsala para migraciones, seed y procesos de sistema.
 */
export async function openDatabase(dataDir?: string): Promise<DbClient> {
  const pg = new PGlite(dataDir);
  const db = drizzle(pg, { schema });
  return {
    pg,
    db,
    close: () => pg.close(),
  };
}

/** Fija el contexto de organización y cambia al rol de aplicación para la transacción actual. */
export async function setTenant(tx: Tx, organizationId: string): Promise<void> {
  await tx.execute(sql`select set_config(${TENANT_SETTING}, ${organizationId}, true)`);
  await tx.execute(sql.raw(`set local role ${TENANT_ROLE}`));
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Ejecuta `fn` en una transacción con el contexto de la organización indicada.
 * Sin una organización válida lanza un error antes de tocar la base: una consulta de negocio
 * nunca se ejecuta sin contexto de tenant.
 */
export async function withTenant<T>(
  db: Db,
  organizationId: string,
  fn: (tx: Tx) => Promise<T>,
): Promise<T> {
  if (typeof organizationId !== "string" || !UUID_RE.test(organizationId)) {
    throw new Error("consulta sin contexto de organización válido");
  }
  return db.transaction(async (tx) => {
    await setTenant(tx, organizationId);
    return fn(tx);
  });
}
