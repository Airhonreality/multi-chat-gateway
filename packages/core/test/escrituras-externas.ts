import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, extname, join, relative, resolve, sep } from "node:path";

/* Detector de escrituras externas (D9, D49 y §5 de docs/diseno-pipeline.md).
   Recorre scripts/, apps/<app>/scripts/ y packages/<paquete>/scripts/ y marca cada fichero que:
   - importa la base (@agency/db, createLiveContainer o un módulo de packages/db/src), o
   - accede al almacén SQLite del gateway (HistoryStore o apps/gateway-baileys/src/history/store), o
   - contiene SQL de escritura (INSERT INTO, UPDATE ... SET, DELETE FROM o DDL).
   Es estático: mira imports directos y SQL literal; no sigue importaciones transitivas. */

export interface HallazgoEscritura {
  /** Ruta relativa a la raíz, con barras normales. */
  ruta: string;
  motivos: string[];
}

const EXTENSIONES = new Set([".ts", ".tsx", ".mts", ".cts", ".js", ".mjs", ".cjs", ".sh"]);

/** Especificador entre comillas de import, from, import() y require(). */
const ESPECIFICADOR = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)["']([^"'\n]+)["']/g;

/* El nombre de la tabla puede ir interpolado (`delete from ${tabla}`), por eso no se exige una letra detrás. */
const SQL_DE_ESCRITURA: readonly RegExp[] = [
  /\binsert\s+into\s+\S/i,
  /\bupdate\s+[^\s;]+\s+set\s/i,
  /\bdelete\s+from\s+\S/i,
  /\b(?:create|drop|alter)\s+table\s/i,
];

function esCarpeta(ruta: string): boolean {
  return existsSync(ruta) && statSync(ruta).isDirectory();
}

function carpetasDeScripts(raiz: string): string[] {
  const carpetas: string[] = [];
  const propia = join(raiz, "scripts");
  if (esCarpeta(propia)) carpetas.push(propia);
  for (const grupo of ["apps", "packages"]) {
    const dir = join(raiz, grupo);
    if (!esCarpeta(dir)) continue;
    for (const nombre of readdirSync(dir).sort()) {
      const candidata = join(dir, nombre, "scripts");
      if (esCarpeta(candidata)) carpetas.push(candidata);
    }
  }
  return carpetas;
}

function ficherosDe(dir: string): string[] {
  const salida: string[] = [];
  for (const entrada of readdirSync(dir, { withFileTypes: true })) {
    if (entrada.name === "node_modules") continue;
    const ruta = join(dir, entrada.name);
    if (entrada.isDirectory()) salida.push(...ficherosDe(ruta));
    else if (entrada.isFile() && EXTENSIONES.has(extname(entrada.name))) salida.push(ruta);
  }
  return salida;
}

function motivosDe(texto: string, archivo: string, raiz: string): string[] {
  const baseSrc = join(raiz, "packages", "db", "src");
  const almacen = join(raiz, "apps", "gateway-baileys", "src", "history", "store");
  let importaLaBase = /\bcreateLiveContainer\b/.test(texto);
  let accedeAlAlmacen = /\bHistoryStore\b/.test(texto);
  for (const [, especificador] of texto.matchAll(ESPECIFICADOR)) {
    if (especificador === "@agency/db" || especificador.startsWith("@agency/db/")) {
      importaLaBase = true;
    } else if (especificador.startsWith(".")) {
      const destino = resolve(dirname(archivo), especificador);
      if (destino === baseSrc || destino.startsWith(baseSrc + sep)) importaLaBase = true;
      if (destino.startsWith(almacen)) accedeAlAlmacen = true;
    }
  }
  const motivos: string[] = [];
  if (importaLaBase) motivos.push("importa la base (@agency/db, createLiveContainer o packages/db/src)");
  if (accedeAlAlmacen) motivos.push("accede al almacén SQLite del gateway (HistoryStore)");
  if (SQL_DE_ESCRITURA.some((re) => re.test(texto))) motivos.push("contiene SQL de escritura");
  return motivos;
}

/** Escanea los scripts de la raíz indicada y devuelve los ficheros que cumplen la regla, ordenados por ruta. */
export function escanearEscriturasExternas(raiz: string): HallazgoEscritura[] {
  const hallazgos: HallazgoEscritura[] = [];
  for (const carpeta of carpetasDeScripts(raiz)) {
    for (const archivo of ficherosDe(carpeta)) {
      const motivos = motivosDe(readFileSync(archivo, "utf8"), archivo, raiz);
      if (motivos.length > 0) hallazgos.push({ ruta: relative(raiz, archivo).split(sep).join("/"), motivos });
    }
  }
  return hallazgos.sort((a, b) => a.ruta.localeCompare(b.ruta));
}
