/*
 * Exporta los nombres reales del gateway (tabla history_names) a un fichero JSONL con identificadores hasheados
 * (HMAC-SHA256 con MCG_NOMBRES_CLAVE). Solo lee la base del gateway (modo solo lectura) y no escribe en ella.
 * Lógica en apps/web/src/lib/nombres/export-gateway.ts.
 *
 * Uso (la clave debe ser la misma que en normalizar-nombres.ts):
 *   MCG_NOMBRES_CLAVE=<16+ caracteres> pnpm names:export --gateway <ruta>/history.sqlite --salida <fichero.jsonl>
 *
 * El fichero contiene nombres de personas: bórralo cuando termines la normalización. Códigos de salida: 0 correcto, 1 error.
 */
import { writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { exportarNombresGateway, LONGITUD_MINIMA_CLAVE, type FilaNombreGateway } from "../src/lib/nombres/export-gateway";

function argumento(nombre: string): string | undefined {
  const i = process.argv.indexOf(nombre);
  const valor = i >= 0 ? process.argv[i + 1]?.trim() : undefined;
  return valor ? valor : undefined;
}

function main(): void {
  const gateway = argumento("--gateway");
  const salida = argumento("--salida");
  const clave = process.env.MCG_NOMBRES_CLAVE ?? "";
  if (!gateway || !salida) throw new Error("uso: --gateway <ruta history.sqlite> --salida <fichero.jsonl>");
  if (clave.length < LONGITUD_MINIMA_CLAVE) {
    throw new Error(`MCG_NOMBRES_CLAVE debe tener al menos ${LONGITUD_MINIMA_CLAVE} caracteres`);
  }

  // Solo lectura: si la ruta no existe, falla en lugar de crear una base vacía.
  const db = new DatabaseSync(gateway, { readOnly: true });
  try {
    const filas = db.prepare("select jid, name, source from history_names").all() as unknown as FilaNombreGateway[];
    const { texto, exportados, omitidos } = exportarNombresGateway(filas, clave);
    writeFileSync(salida, texto, { mode: 0o600 });
    console.log(JSON.stringify({ leidas: filas.length, exportados, omitidos, salida }));
  } finally {
    db.close();
  }
}

try {
  main();
} catch (error) {
  console.error(`error: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
