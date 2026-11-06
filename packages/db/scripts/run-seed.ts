// Aplica migraciones y carga el seed (idempotente). Uso: pnpm --filter @agency/db db:seed
// Usa el mismo destino que db:migrate (DATABASE_URL o PGLITE_DATA_DIR).
import { openDatabaseFromEnv } from "../src/connection";
import { migrateDatabase } from "../src/migrate";
import { seedFixtures } from "../src/seed";

async function main(): Promise<void> {
  const client = await openDatabaseFromEnv();
  try {
    await migrateDatabase(client);
    await seedFixtures(client.db);
    console.log("Seed cargado");
  } finally {
    await client.close();
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
