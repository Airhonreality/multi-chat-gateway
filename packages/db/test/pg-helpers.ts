import { randomUUID } from "node:crypto";
import { describe } from "vitest";
import postgres from "postgres";
import { type DbClient, openPostgres } from "../src/connection";
import { migrateDatabase } from "../src/migrate";

/*
 * Ayudas para las pruebas contra Postgres real (*.pg.test.ts).
 * - DATABASE_URL apunta al servidor (docker-compose local o Neon). Sin ella, estas pruebas se saltan.
 * - PG_REQUIRED=1 (lo fija `test:pg`) convierte la ausencia de DATABASE_URL en error, para que
 *   la prueba de Postgres nunca pase en silencio.
 * - Cada fichero trabaja en una base temporal propia, creada en el mismo servidor, migrada desde
 *   cero y borrada al final. La base de desarrollo no se toca.
 */

export const PG_URL: string | undefined = process.env.DATABASE_URL?.trim() || undefined;

if (process.env.PG_REQUIRED === "1" && !PG_URL) {
  throw new Error("PG_REQUIRED=1 pero DATABASE_URL no está definida: las pruebas de Postgres no pueden saltarse");
}

/** `describe` que solo se ejecuta con DATABASE_URL. */
export const describePg = PG_URL ? describe : describe.skip;

export interface PgTestDatabase {
  client: DbClient;
  url: string;
  dispose(): Promise<void>;
}

/** Crea una base temporal migrada desde cero en el servidor de DATABASE_URL. */
export async function createPgTestDatabase(): Promise<PgTestDatabase> {
  if (!PG_URL) throw new Error("createPgTestDatabase: falta DATABASE_URL");
  const name = `agency_test_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
  const admin = postgres(PG_URL, { max: 1, prepare: false, onnotice: () => undefined });
  await admin.unsafe(`create database "${name}"`);
  const target = new URL(PG_URL);
  target.pathname = `/${name}`;
  const url = target.toString();
  const client = openPostgres(url, { max: 10 });
  try {
    await migrateDatabase(client);
  } catch (error) {
    await client.close();
    await admin.unsafe(`drop database if exists "${name}" with (force)`);
    await admin.end({ timeout: 5 });
    throw error;
  }
  return {
    client,
    url,
    dispose: async () => {
      await client.close();
      await admin.unsafe(`drop database if exists "${name}" with (force)`);
      await admin.end({ timeout: 5 });
    },
  };
}

/** Conexión corta a una URL de Postgres de prueba (administración de roles y esquemas temporales). Cerrar con `end`. */
export function conexionPrueba(url: string): ReturnType<typeof postgres> {
  return postgres(url, { max: 1, prepare: false, onnotice: () => undefined });
}
