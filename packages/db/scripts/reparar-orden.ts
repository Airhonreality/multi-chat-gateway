// Entrada de la etapa de reparación del orden del historial (D106: la corrección de estado es una etapa del pipeline,
// no un SQL suelto). Aplica las migraciones pendientes y luego repara el orden de cada organización (seq, última hora,
// hora de WhatsApp de los mensajes en vivo heredados y los avisos fuera de la actividad).
//
// Excepción de emergencia de R6: la escritura va por repararOrdenHistorial (core), nunca por SQL directo. Sin --aplicar no
// escribe; con --aplicar deja una línea de registro de uso en stderr.
// Uso: pnpm --filter @agency/db db:reparar-orden -- [--aplicar] [--org <uuid>]
//   Sin --aplicar: dry-run (solo cuenta lo que cambiaría). Con --aplicar: escribe. Repetirlo no cambia nada.
//   PGLITE_DATA_DIR (o DATABASE_URL) elige la base, igual que db:migrate.
import { openDatabaseFromEnv } from "../src/connection";
import { migrateDatabase } from "../src/migrate";
import { lineaAuditoriaReparacion, repararOrdenHistorialEnBase } from "../src/reparacion-orden-historial";

function argumento(nombre: string): string | undefined {
  const i = process.argv.indexOf(nombre);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main(): Promise<void> {
  const aplicar = process.argv.includes("--aplicar");
  const organizationId = argumento("--org");
  const client = await openDatabaseFromEnv();
  try {
    await migrateDatabase(client);
    const informe = await repararOrdenHistorialEnBase(client, { dryRun: !aplicar, ...(organizationId ? { organizationId } : {}) });
    // Registro de uso (excepción de emergencia de R6): una línea en stderr, también en dry-run, para dejar constancia.
    console.error(
      lineaAuditoriaReparacion(informe, {
        fecha: new Date(),
        base: process.env.DB_DRIVER ?? "sin-driver",
        ...(organizationId ? { organizationId } : {}),
      }),
    );
    console.log(JSON.stringify(informe, null, 2));
  } finally {
    await client.close();
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
