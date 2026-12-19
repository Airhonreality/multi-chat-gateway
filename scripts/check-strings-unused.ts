/*
 * M-07 (docs/ux-review/diagnostico-cognitivo.md): claves de apps/web/src/lib/strings.ts sin uso.
 *
 * Recorre las hojas de `strings` (valores de texto) y busca referencias en apps/web/src y apps/web/tests/e2e:
 *   - `strings.a.b.c` completo: la clave está en uso.
 *   - Un prefijo usado sin continuar con `.` (p. ej. `strings.account.roles[rol]` o `const { x } = strings.holder`):
 *     uso dinámico; se cuenta como uso de todas las hojas bajo ese prefijo.
 * Ejecución: pnpm --filter web check:strings (tsx). Sale con código 0; la cifra es informativa.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { strings } from "../apps/web/src/lib/strings";

const ROOT = resolve(import.meta.dirname, "..");
const STRINGS_FILE = resolve(ROOT, "apps/web/src/lib/strings.ts");
const SCAN_DIRS = [resolve(ROOT, "apps/web/src"), resolve(ROOT, "apps/web/tests/e2e")];
const EXTENSIONS = [".ts", ".tsx", ".mjs", ".js", ".jsx"];

function listFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...listFiles(full));
    else if (EXTENSIONS.some((ext) => name.endsWith(ext)) && full !== STRINGS_FILE) out.push(full);
  }
  return out;
}

function leaves(node: unknown, prefix: string[] = []): string[][] {
  if (typeof node === "string" || Array.isArray(node)) return [prefix];
  if (node && typeof node === "object") {
    return Object.entries(node).flatMap(([key, value]) => leaves(value, [...prefix, key]));
  }
  return [];
}

const corpus = SCAN_DIRS.flatMap(listFiles).map((file) => readFileSync(file, "utf8")).join("\n");

const escape = (path: string) => path.replace(/\./g, "\\.");

/** Hoja usada con su ruta completa: `strings.a.b.c` no seguido de más identificadores. */
function fullPathUsed(path: string): boolean {
  return new RegExp(`\\bstrings\\.${escape(path)}(?![\\w$])`).test(corpus);
}

/** Prefijo usado sin continuar con `.`: uso dinámico o del objeto entero (cubre todas las hojas de debajo). */
function prefixUsedWhole(prefix: string): boolean {
  return new RegExp(`\\bstrings\\.${escape(prefix)}(?![\\w$.])`).test(corpus);
}

const allLeaves = leaves(strings).map((segments) => segments.join("."));
const unused: string[] = [];

for (const path of allLeaves) {
  if (fullPathUsed(path)) continue;
  const segments = path.split(".");
  const dynamicUse = segments.slice(0, -1).some((_, i) => prefixUsedWhole(segments.slice(0, i + 1).join(".")));
  if (!dynamicUse) unused.push(path);
}

const total = allLeaves.length;
console.log(`Claves de strings.ts: ${total}`);
console.log(`Claves sin referencias en apps/web/src y tests/e2e: ${unused.length}`);
for (const path of unused) console.log(`  - ${path}`);
console.log(`(Revisar a mano las claves de prefijos dinámicos; ${relative(ROOT, STRINGS_FILE).split(sep).join("/")} no se escanea.)`);
