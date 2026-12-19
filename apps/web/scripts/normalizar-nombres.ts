/*
 * Normaliza los nombres provisionales ya guardados en la base web (handles "@…", "(sin nombre)", números):
 * los sustituye por el nombre real del gateway (export de exportar-nombres-gateway.ts) cuando lo hay, o los deja
 * vacíos (contacto "", chat NULL). Un nombre real nunca cambia. Lógica en apps/web/src/lib/nombres/normalizar-nombres.ts.
 *
 * Por defecto NO escribe (dry-run). Para escribir, añade --aplicar.
 *
 * Uso (con la app web y el gateway PARADOS: PGlite es de un solo proceso):
 *   MCG_NOMBRES_CLAVE=<misma clave del export> pnpm names:normalize --base <ruta PGlite> --export <fichero.jsonl>
 *   MCG_NOMBRES_CLAVE=<misma clave del export> pnpm names:normalize --base <ruta PGlite> --export <fichero.jsonl> --aplicar
 *
 * Base: --base, o PGLITE_DATA_DIR. Debe ser un directorio PGlite existente (se comprueba PG_VERSION): nunca crea una base.
 * Códigos de salida: 0 correcto, 1 error.
 */
import { existsSync, readFileSync } from "node:fs";
import * as path from "node:path";
import { openDatabase } from "@agency/db";
import { claveCoincideConExport, leerExportNombres, LONGITUD_MINIMA_CLAVE } from "../src/lib/nombres/export-gateway";
import { normalizarNombres } from "../src/lib/nombres/normalizar-nombres";

function argumento(nombre: string): string | undefined {
  const i = process.argv.indexOf(nombre);
  const valor = i >= 0 ? process.argv[i + 1]?.trim() : undefined;
  return valor ? valor : undefined;
}

async function main(): Promise<void> {
  const base = argumento("--base") ?? process.env.PGLITE_DATA_DIR?.trim();
  const exportado = argumento("--export");
  const aplicar = process.argv.includes("--aplicar");
  const clave = process.env.MCG_NOMBRES_CLAVE ?? "";
  if (!base) throw new Error("indica la base: --base <ruta PGlite> o PGLITE_DATA_DIR");
  if (!exportado) throw new Error("indica el export del gateway: --export <fichero.jsonl>");
  if (clave.length < LONGITUD_MINIMA_CLAVE) {
    throw new Error(`MCG_NOMBRES_CLAVE debe tener al menos ${LONGITUD_MINIMA_CLAVE} caracteres`);
  }
  if (!existsSync(path.join(base, "PG_VERSION"))) throw new Error(`no es un directorio PGlite existente: ${base}`);

  const { nombres, lineasInvalidas, control } = leerExportNombres(readFileSync(exportado, "utf8"));
  // Con otra clave no habría coincidencias: los vacíos y los NULL se aplicarían sin nombre real. Se aborta antes.
  if (!claveCoincideConExport(clave, control)) {
    throw new Error("MCG_NOMBRES_CLAVE no es la clave con la que se generó el export (o el export no tiene línea de control)");
  }
  const cliente = await openDatabase(base);
  try {
    const informe = await normalizarNombres(cliente.pg, { aplicar, nombresGateway: nombres, clave });
    console.log(
      JSON.stringify({ modo: aplicar ? "aplicar" : "dry-run", nombresDelGateway: nombres.size, lineasInvalidas, ...informe }, null, 2),
    );
    if (!aplicar) console.log("dry-run: no se ha escrito nada. Con --aplicar (web y gateway parados) se escribe.");
  } finally {
    await cliente.close();
  }
}

main().catch((error: unknown) => {
  console.error(`error: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
