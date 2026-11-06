// Aplica las migraciones pendientes (0000 a 0004 y las que lleguen).
// Uso: pnpm --filter @agency/db db:migrate
//   DATABASE_URL definida  -> Postgres (docker-compose local o Neon). Sin contraseñas en los logs.
//   Sin DATABASE_URL       -> PGlite en PGLITE_DATA_DIR (por defecto ./.pglite).
import { type DbEnv, openDatabaseFromEnv, resolveDbDriver } from "../src/connection";
import { migrateDatabase } from "../src/migrate";

/** Destino legible sin credenciales: driver, host, puerto y base. */
function describeTarget(env: DbEnv): string {
  if (resolveDbDriver(env) === "pglite") return `PGlite en ${env.PGLITE_DATA_DIR ?? "./.pglite"}`;
  const url = new URL(env.DATABASE_URL ?? "");
  return `Postgres ${url.hostname}:${url.port || "5432"}${url.pathname}`;
}

async function main(): Promise<void> {
  const target = describeTarget(process.env);
  const client = await openDatabaseFromEnv();
  try {
    await migrateDatabase(client);
    console.log(`Migraciones aplicadas en ${target}`);
  } finally {
    await client.close();
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
