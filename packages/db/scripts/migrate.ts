// Aplica las migraciones a la base PGlite local.
// Uso: pnpm --filter @agency/db db:migrate  (variable opcional PGLITE_DATA_DIR, por defecto ./.pglite)
import { openDatabase } from "../src/connection";
import { migrateDatabase } from "../src/migrate";

async function main(): Promise<void> {
  const dataDir = process.env.PGLITE_DATA_DIR ?? "./.pglite";
  const client = await openDatabase(dataDir);
  try {
    await migrateDatabase(client.db);
    console.log(`Migraciones aplicadas en ${dataDir}`);
  } finally {
    await client.close();
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
