/**
 * Rotación de la clave maestra (doc 06, §4.3; E13). Procedimiento explícito, con tres pasos:
 *
 *   1. generate --out <fichero>     Crea una clave nueva (32 bytes aleatorios). Nunca la imprime.
 *                                   El fichero se crea con modo 0600 fuera del repositorio.
 *   2. run --new-key-file <fichero> Re-cifra en lotes todas las filas de `secrets` con la clave nueva
 *                                   y verifica que todas descifran. Es reanudable: volver a ejecutarlo
 *                                   procesa solo lo pendiente.
 *   3. Solo después de `run` correcto, cambiar ENCRYPTION_MASTER_KEY (y ENCRYPTION_MASTER_KEY_VERSION)
 *      en el entorno de producción, y retirar la anterior. El script pide confirmación escrita y no
 *      borra nada por su cuenta.
 *
 * Entorno de `run`:
 *   DATABASE_URL                 Conexión de servicio (superusuario o BYPASSRLS; ver key-rotation.ts).
 *   ENCRYPTION_MASTER_KEY        Clave ACTUAL (la que cifra las filas con key_version = from).
 *   ENCRYPTION_MASTER_KEY_VERSION  Versión de la clave actual (por defecto 1). La nueva es +1.
 *
 * Uso:  pnpm secrets:rotate-master generate --out /ruta/fuera/del/repo/clave-nueva.txt
 *       pnpm secrets:rotate-master run --new-key-file /ruta/fuera/del/repo/clave-nueva.txt [--batch 100] [--dry-run]
 */
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { openPostgres } from "../packages/db/src/connection";
import {
  assertSeesAllRows,
  generateMasterKey,
  masterKeyFingerprint,
  parseMasterKey,
  rotateMasterKey,
  sameMasterKey,
  summarizeSecretVersions,
  verifyMasterKeyRotation,
  type MasterKey,
} from "../packages/db/src/key-rotation";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

type Out = (line: string) => void;
const out: Out = (line) => console.log(line);
function fail(message: string): never {
  console.error(`Error: ${redactUrl(message)}`);
  process.exit(1);
}

/** Un mensaje de error de la base puede contener la URL: se sustituye antes de imprimirlo. */
function redactUrl(message: string): string {
  const url = process.env.DATABASE_URL?.trim();
  return url ? message.split(url).join("[DATABASE_URL]") : message;
}

function argValue(args: string[], name: string): string | undefined {
  const index = args.indexOf(name);
  if (index === -1) return undefined;
  const value = args[index + 1];
  if (!value || value.startsWith("--")) fail(`falta el valor de ${name}`);
  return value;
}

/** `generate`: crea el fichero de la clave nueva. Falla si ya existe o si está dentro del repositorio. */
export function generateKeyFile(target: string): { fingerprint: string } {
  const absolute = path.resolve(target);
  const relative = path.relative(REPO_ROOT, absolute);
  if (!relative.startsWith("..") && !path.isAbsolute(relative)) {
    throw new Error("la clave nueva no puede guardarse dentro del repositorio");
  }
  if (existsSync(absolute)) throw new Error("el fichero ya existe; no se sobrescribe");
  const key = generateMasterKey();
  writeFileSync(absolute, `${key.toString("base64")}\n`, { flag: "wx", mode: 0o600 });
  return { fingerprint: masterKeyFingerprint(key) };
}

/** Lee la clave nueva de un fichero. Avisa si los permisos son más abiertos que 0600. */
export function readKeyFile(target: string, warn: Out): MasterKey {
  if (!existsSync(target)) throw new Error("no existe el fichero de la clave nueva");
  const mode = statSync(target).mode & 0o777;
  if ((mode & 0o077) !== 0) warn(`Aviso: el fichero de la clave tiene permisos ${mode.toString(8)}; recomendado 600.`);
  try {
    return parseMasterKey(readFileSync(target, "utf8").trim());
  } catch {
    throw new Error("el fichero de la clave nueva no contiene 32 bytes en base64");
  }
}

async function run(args: string[]): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL?.trim();
  if (!databaseUrl) fail("falta DATABASE_URL");
  const currentBase64 = process.env.ENCRYPTION_MASTER_KEY?.trim();
  if (!currentBase64) fail("falta ENCRYPTION_MASTER_KEY (la clave actual, la que cifra las filas)");

  const newKeyFile = argValue(args, "--new-key-file");
  if (!newKeyFile) fail("falta --new-key-file");
  const batchText = argValue(args, "--batch") ?? "100";
  const batchSize = Number(batchText);
  if (!Number.isInteger(batchSize) || batchSize < 1) fail("--batch debe ser un entero positivo");
  const dryRun = args.includes("--dry-run");

  const fromVersion = Number(process.env.ENCRYPTION_MASTER_KEY_VERSION ?? "1");
  if (!Number.isInteger(fromVersion) || fromVersion < 1) fail("ENCRYPTION_MASTER_KEY_VERSION debe ser un entero >= 1");
  const toVersion = fromVersion + 1;

  const oldKey = parseMasterKey(currentBase64);
  const newKey = readKeyFile(newKeyFile, out);
  if (sameMasterKey(oldKey, newKey)) {
    fail("la clave del fichero es la misma que ENCRYPTION_MASTER_KEY. Rota antes de cambiar la variable.");
  }
  out(`Clave actual: versión ${fromVersion} (${masterKeyFingerprint(oldKey)}). Clave nueva: versión ${toVersion} (${masterKeyFingerprint(newKey)}).`);

  const client = openPostgres(databaseUrl, { max: 2 });
  try {
    await assertSeesAllRows(client.db);

    if (dryRun) {
      const summary = await summarizeSecretVersions(client.db);
      out(`Simulación: filas por versión: ${summary.map((r) => `v${r.version}=${r.n}`).join(", ") || "ninguna"}.`);
      return;
    }

    const report = await rotateMasterKey(client.db, {
      oldKey,
      newKey,
      fromVersion,
      toVersion,
      batchSize,
      afterBatch: ({ batches, rotated }) => out(`Lote ${batches} confirmado (${rotated} filas re-cifradas hasta ahora).`),
    });
    out(`Rotación: total ${report.total}, re-cifradas ${report.rotated}, ya en v${toVersion} ${report.alreadyCurrent}, lotes ${report.batches}.`);

    const verification = await verifyMasterKeyRotation(client.db, { newKey, toVersion });
    out(`Verificación: total ${verification.total}, descifran con la clave nueva ${verification.current}, pendientes ${verification.pending}, no descifran ${verification.undecryptable}.`);
    if (!verification.ok) {
      fail("la verificación no pasa. No retires la clave anterior; vuelve a ejecutar `run` o revisa las filas.");
    }

    out("");
    out("Verificación correcta. Siguientes pasos, a mano:");
    out("  1. Pon ENCRYPTION_MASTER_KEY con el contenido del fichero de la clave nueva y ENCRYPTION_MASTER_KEY_VERSION=" + toVersion + " en producción.");
    out("  2. Despliega o reinicia la aplicación y comprueba /admin/health.");
    out("  3. Guarda la clave nueva en el gestor de contraseñas y borra el fichero local.");
    out("  4. Retira la clave anterior de Vercel y de tus copias.");

    if (process.stdin.isTTY) {
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      const answer = await rl.question("Escribe RETIRAR cuando hayas completado los pasos 1 a 4 para cerrar el procedimiento: ");
      rl.close();
      out(answer.trim() === "RETIRAR" ? "Procedimiento cerrado. La clave anterior ya no es necesaria para esta base." : "No confirmado: la clave anterior sigue pendiente de retirar.");
    }
  } finally {
    await client.close();
  }
}

async function main(): Promise<void> {
  const [command, ...args] = process.argv.slice(2);
  if (command === "generate") {
    const target = argValue(args, "--out");
    if (!target) fail("falta --out <fichero fuera del repositorio>");
    try {
      const { fingerprint } = generateKeyFile(target);
      out(`Clave nueva guardada en ${path.resolve(target)} (${fingerprint}, 32 bytes, modo 0600). El valor no se muestra.`);
    } catch (error) {
      fail(error instanceof Error ? error.message : String(error));
    }
    return;
  }
  if (command === "run") {
    try {
      await run(args);
    } catch (error) {
      fail(error instanceof Error ? error.message : String(error));
    }
    return;
  }
  fail("uso: rotate-master-key.ts generate --out <fichero> | run --new-key-file <fichero> [--batch N] [--dry-run]");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  void main();
}
