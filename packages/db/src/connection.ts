import { PGlite } from "@electric-sql/pglite";
import { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import { drizzle as drizzlePostgres } from "drizzle-orm/postgres-js";
import { PgDatabase, PgTransaction, type PgQueryResultHKT } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import * as schema from "./schema";

/**
 * Conexión común a PGlite y a Postgres (postgres.js). Los repositorios solo usan la API de
 * consultas de Drizzle, que es igual en los dos drivers. Ver docs/decisions/e5-base-de-datos.md, §9.
 */
export type Db = PgDatabase<PgQueryResultHKT, typeof schema>;
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/**
 * Rol de aplicación sin superusuario y sin BYPASSRLS (creado en la migración de RLS).
 * Las consultas de negocio por organización se ejecutan con este rol dentro de
 * `withTenant`, así que RLS se aplica de verdad. Ver docs/decisions/e5-base-de-datos.md.
 */
export const TENANT_ROLE = "app_user";

/** Parámetro de sesión que lee la función `app_current_org()` de la migración de RLS. */
export const TENANT_SETTING = "app.organization_id";

export type DbDriver = "pglite" | "postgres";

/** Variables de entorno que leen las funciones de este módulo (process.env o un objeto de prueba). */
export type DbEnv = Record<string, string | undefined>;

interface DbClientBase {
  readonly db: Db;
  close(): Promise<void>;
}

/** Conexión PGlite: `pg` es la instancia de PGlite (para clonar en pruebas y leer en crudo). */
export interface PgliteDbClient extends DbClientBase {
  readonly driver: "pglite";
  readonly pg: PGlite;
}

/** Conexión Postgres (postgres.js): no hay instancia PGlite. */
export interface PostgresDbClient extends DbClientBase {
  readonly driver: "postgres";
  readonly pg: null;
}

export type DbClient = PgliteDbClient | PostgresDbClient;

/**
 * Driver activo. Lo fija `DB_DRIVER=pglite|postgres` y es obligatorio fuera de pruebas: la presencia
 * de DATABASE_URL ya no lo decide, porque una URL en el .env cambiaba la base en silencio. En pruebas
 * (VITEST o NODE_ENV=test) sin DB_DRIVER se usa PGlite. Sin DB_DRIVER fuera de pruebas lanza un error.
 */
export function resolveDbDriver(env: DbEnv = process.env): DbDriver {
  const explicit = env.DB_DRIVER?.trim();
  if (explicit) {
    if (explicit === "pglite" || explicit === "postgres") return explicit;
    throw new Error(`DB_DRIVER desconocido: "${explicit}" (usa pglite o postgres)`);
  }
  if (env.VITEST || env.NODE_ENV === "test") return "pglite";
  throw new Error(
    "DB_DRIVER no está definido. Usa DB_DRIVER=postgres (con DATABASE_URL) o DB_DRIVER=pglite (con PGLITE_DATA_DIR). DATABASE_URL ya no elige el driver.",
  );
}

/**
 * Abre PGlite. Sin `dataDir` la base vive en memoria (pruebas); con ruta, en disco.
 * La conexión es de superusuario: úsala para migraciones, seed y procesos de sistema.
 */
export async function openDatabase(dataDir?: string): Promise<PgliteDbClient> {
  const pg = new PGlite(dataDir);
  const db = drizzlePglite(pg, { schema }) as unknown as Db;
  return {
    driver: "pglite",
    pg,
    db,
    close: () => pg.close(),
  };
}

/**
 * Abre Postgres por URL (`postgres://usuario:clave@host:puerto/base`). Usa postgres.js con
 * `prepare: false`, que es compatible con el pooler de Neon (modo transacción) y con Postgres local.
 * La contraseña nunca se escribe en el código: la URL llega de DATABASE_URL.
 */
export function openPostgres(url: string, options: { max?: number } = {}): PostgresDbClient {
  if (!/^postgres(ql)?:\/\//.test(url)) {
    throw new Error("DATABASE_URL debe empezar por postgres:// o postgresql://");
  }
  const client = postgres(url, {
    max: options.max ?? 10,
    prepare: false,
    onnotice: () => undefined,
  });
  const db = drizzlePostgres(client, { schema }) as unknown as Db;
  return {
    driver: "postgres",
    pg: null,
    db,
    close: () => client.end({ timeout: 5 }),
  };
}

/** Abre la conexión indicada por el entorno (ver resolveDbDriver). */
export async function openDatabaseFromEnv(env: DbEnv = process.env): Promise<DbClient> {
  if (resolveDbDriver(env) === "postgres") {
    const url = env.DATABASE_URL?.trim();
    if (!url) throw new Error("DB_DRIVER=postgres requiere DATABASE_URL");
    return openPostgres(url);
  }
  return openDatabase(env.PGLITE_DATA_DIR);
}

/** Fija el contexto de organización y cambia al rol de aplicación para la transacción actual. */
export async function setTenant(tx: Tx, organizationId: string): Promise<void> {
  await tx.execute(sql`select set_config(${TENANT_SETTING}, ${organizationId}, true)`);
  await tx.execute(sql.raw(`set local role ${TENANT_ROLE}`));
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Ejecuta `fn` con el contexto de la organización indicada. Si `executor` ya es una transacción
 * (unidad de trabajo, ver UnitOfWork en core), reutiliza esa transacción: así todo lo escrito en
 * el caso de uso se confirma o se deshace junto. Si es la conexión, abre una transacción propia.
 * Sin una organización válida lanza un error antes de tocar la base.
 */
export async function withTenant<T>(
  executor: Db,
  organizationId: string,
  fn: (tx: Tx) => Promise<T>,
): Promise<T> {
  if (typeof organizationId !== "string" || !UUID_RE.test(organizationId)) {
    throw new Error("consulta sin contexto de organización válido");
  }
  if (executor instanceof PgTransaction) {
    await setTenant(executor as unknown as Tx, organizationId);
    return fn(executor as unknown as Tx);
  }
  return executor.transaction(async (tx) => {
    await setTenant(tx, organizationId);
    return fn(tx);
  });
}
