// Apertura de prueba de una copia de PGlite. Solo lee: no crea tablas, no inserta ni borra nada.
// Uso: node comprobar-pglite.mjs <carpeta-packages/db> <directorio-de-la-copia>
// Sale con 0 y escribe "tablas=N" si la base abre y responde; sale con 1 y escribe el motivo si no.
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import * as path from "node:path";

const [dbDir, copia] = process.argv.slice(2);
if (!dbDir || !copia) {
  console.error("uso: comprobar-pglite.mjs <packages/db> <copia>");
  process.exit(1);
}

try {
  const requerir = createRequire(pathToFileURL(path.join(dbDir, "package.json")));
  const { PGlite } = await import(pathToFileURL(requerir.resolve("@electric-sql/pglite")).href);
  const pg = new PGlite(copia);
  try {
    await pg.waitReady;
    const res = await pg.query(
      "SELECT COUNT(*)::int AS n FROM information_schema.tables WHERE table_schema = 'public'",
    );
    console.log(`tablas=${res.rows[0].n}`);
  } finally {
    await pg.close();
  }
} catch (error) {
  const texto = typeof error?.message === "string" ? error.message : JSON.stringify(error) ?? "error desconocido";
  console.error(`la base no abre (${texto.split("\n")[0]})`);
  process.exit(1);
}
