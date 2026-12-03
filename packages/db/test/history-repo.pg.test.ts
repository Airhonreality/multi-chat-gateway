import { randomUUID } from "node:crypto";
import { describe } from "vitest";
import postgres from "postgres";
import { type DbClient, openPostgres } from "../src/connection";
import { migrateDatabase } from "../src/migrate";
import { historyRepositoryContract } from "./history-contract";

/*
 * Mismo contrato que history-repo.test.ts, contra Postgres real (p. ej. Neon o un Postgres local).
 * Solo se ejecuta si DATABASE_URL_TEST está definida. Crea una base temporal migrada desde cero
 * y la borra al terminar; la base indicada en la URL no se toca.
 */
const TEST_URL = process.env.DATABASE_URL_TEST?.trim() || undefined;

async function openTempPostgres(): Promise<{ client: DbClient; dispose: () => Promise<void> }> {
  const name = `agency_hist_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
  const admin = postgres(TEST_URL!, { max: 1, prepare: false, onnotice: () => undefined });
  await admin.unsafe(`create database "${name}"`);
  const target = new URL(TEST_URL!);
  target.pathname = `/${name}`;
  const client = openPostgres(target.toString(), { max: 5 });
  await migrateDatabase(client);
  return {
    client,
    dispose: async () => {
      await client.close();
      await admin.unsafe(`drop database if exists "${name}" with (force)`);
      await admin.end({ timeout: 5 });
    },
  };
}

describe.skipIf(!TEST_URL)("historial: repositorio sobre Postgres real (DATABASE_URL_TEST)", () => {
  historyRepositoryContract("contrato (Postgres)", { open: openTempPostgres });
});
