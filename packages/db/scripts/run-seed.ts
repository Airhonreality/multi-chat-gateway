// Aplica migraciones y carga el seed en la base PGlite local (idempotente).
// Uso: pnpm --filter @agency/db db:seed  (variable opcional PGLITE_DATA_DIR, por defecto ./.pglite)
import { openDatabase } from "../src/connection";
import { migrateDatabase } from "../src/migrate";
import { seedFixtures } from "../src/seed";

async function main(): Promise<void> {
  const dataDir = process.env.PGLITE_DATA_DIR ?? "./.pglite";
  const client = await openDatabase(dataDir);
  try {
    await migrateDatabase(client.db);
    await seedFixtures(client.db);
    console.log(`Seed cargado en ${dataDir}`);
  } finally {
    await client.close();
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
