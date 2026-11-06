import { receiptRaceScenarios } from "./receipts-race-contract";
import { openMigrated } from "./helpers";

/* E6 §12: carrera de recibos sobre PGlite con RLS (la misma prueba corre contra Postgres en receipts-race.pg.test.ts). */

receiptRaceScenarios("PGlite + RLS", async () => {
  const client = await openMigrated();
  return { client, close: () => client.close() };
});
