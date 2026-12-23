import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { Writable } from "node:stream";
import { createInterface } from "node:readline/promises";
import {
  HOLDER_STEPS,
  checkLevel0,
  holderStepStatus,
  type EnvInput,
  type Level0Result,
} from "../apps/web/src/app/setup/instance-check";
import { KEY_NAMES, generateKeys, maskValue, runSetupKeys } from "./setup-keys";

/**
 * Asistente de instalación por terminal (E12, docs/06 sección 3 y docs/deploy/checklist.md).
 *
 *   pnpm setup:instance                 Flujo completo en el directorio actual (la raíz del repo con pnpm).
 *   pnpm setup:instance --dir <ruta>    Lo mismo en otro directorio (p. ej. fuera del repositorio).
 *   pnpm setup:instance --check         Solo valida el .env.local existente. No pregunta ni escribe.
 *
 * Pasos: verifica node y pnpm; genera las claves que falten (sin tocar las existentes); pide
 * DATABASE_URL y APP_URL si no están; valida el nivel 0 con las reglas de live; muestra la lista de
 * pasos del titular. No llama a ningún servicio externo. Los valores nunca se imprimen.
 *
 * Sin terminal interactiva, las respuestas se leen de stdin, una línea por pregunta (DATABASE_URL y luego APP_URL).
 */

type ToolCheck = { name: string; ok: boolean; detail: string };

export function parseEnvText(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const idx = line.indexOf("=");
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim();
    let value = line.slice(idx + 1).trim();
    if (/^(['"]).*\1$/.test(value)) value = value.slice(1, -1);
    out[key] = value;
  }
  return out;
}

/** Actualiza o añade claves sin tocar el resto del archivo (comentarios incluidos). Modo 0600. */
export function upsertEnvFile(target: string, updates: Record<string, string>): void {
  const text = existsSync(target) ? readFileSync(target, "utf8") : "";
  const lines = text === "" ? [] : text.replace(/\r?\n$/, "").split(/\r?\n/);
  const done = new Set<string>();
  const out = lines.map((line) => {
    const match = /^([A-Za-z_][A-Za-z0-9_]*)=/.exec(line);
    if (match && Object.prototype.hasOwnProperty.call(updates, match[1]!)) {
      done.add(match[1]!);
      return `${match[1]}=${updates[match[1]!]}`;
    }
    return line;
  });
  for (const [key, value] of Object.entries(updates)) {
    if (!done.has(key)) out.push(`${key}=${value}`);
  }
  writeFileSync(target, `${out.join("\n")}\n`, { mode: 0o600 });
  chmodSync(target, 0o600);
}

export function checkTools(): ToolCheck[] {
  const nodeVersion = process.versions.node;
  const nodeMajor = Number(nodeVersion.split(".")[0]);
  let pnpmVersion: string | null = null;
  try {
    pnpmVersion = execFileSync("pnpm", ["--version"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    pnpmVersion = null;
  }
  return [
    {
      name: "node",
      ok: nodeMajor >= 22,
      detail: `v${nodeVersion} (se requiere >= 22; .nvmrc indica 26.13.0)`,
    },
    {
      name: "pnpm",
      ok: pnpmVersion !== null && pnpmVersion.split(".")[0] === "9",
      detail: pnpmVersion ? `${pnpmVersion} (la serie 9 es la soportada; pnpm 12 no sirve)` : "no encontrado en PATH",
    },
  ];
}

function printResult(result: Level0Result, log: (line: string) => void): void {
  if (result.ok) {
    log("Nivel 0 válido: el arranque en live aceptaría estas variables.");
    return;
  }
  log(`Faltan o no son válidas ${result.issues.length} variable(s):`);
  for (const issue of result.issues) {
    log(`  - ${issue.name}: ${issue.kind === "missing" ? "falta" : `no válida: ${issue.detail}`}`);
  }
}

function printChecklist(raw: EnvInput, result: Level0Result, log: (line: string) => void): void {
  log("");
  log("Pasos del titular (cuentas y decisiones; este comando no los hace):");
  for (const step of HOLDER_STEPS) {
    const status = holderStepStatus(step, raw, result.issues);
    log(`  [${status}] ${step.title}`);
  }
}

type Asker = { ask(question: string, opts?: { secret?: boolean }): Promise<string>; close(): void };

function createAsker(): Asker {
  if (process.stdin.isTTY) {
    let muted = false;
    const output = new Writable({
      write(chunk, encoding, callback) {
        if (!muted) process.stdout.write(chunk, encoding as BufferEncoding);
        callback();
      },
    });
    const rl = createInterface({ input: process.stdin, output, terminal: true });
    return {
      async ask(question, opts) {
        process.stdout.write(question);
        muted = Boolean(opts?.secret);
        const answer = await rl.question("");
        muted = false;
        process.stdout.write("\n");
        return answer.trim();
      },
      close: () => rl.close(),
    };
  }

  // Sin terminal: las respuestas vienen de stdin, una línea por pregunta, leído una sola vez y solo si hace falta.
  let lines: string[] | null = null;
  return {
    async ask(question) {
      if (lines === null) {
        process.stdin.setEncoding("utf8");
        let data = "";
        for await (const chunk of process.stdin) data += chunk;
        lines = data.split(/\r?\n/);
      }
      process.stdout.write(`${question}\n`);
      return (lines.shift() ?? "").trim();
    },
    close: () => {},
  };
}

async function ensureKeys(target: string, log: (line: string) => void): Promise<void> {
  if (!existsSync(target)) {
    await runSetupKeys({ target, force: false, confirm: async () => false, log });
    return;
  }
  const current = parseEnvText(readFileSync(target, "utf8"));
  const missing = KEY_NAMES.filter((name) => !current[name]);
  if (missing.length === 0) {
    log("Claves ya presentes en .env.local: no se regeneran.");
    return;
  }
  const keys = generateKeys();
  upsertEnvFile(target, Object.fromEntries(missing.map((name) => [name, keys[name]])));
  log(`Generadas las claves que faltaban (solo huella): ${missing.map((name) => `${name} ${maskValue(keys[name])}`).join(", ")}`);
}

export interface ParsedArgs {
  dir: string | null;
  check: boolean;
}

export function parseArgs(argv: string[]): ParsedArgs {
  const idx = argv.indexOf("--dir");
  const dir = idx >= 0 && argv[idx + 1] ? argv[idx + 1]! : null;
  return { dir, check: argv.includes("--check") };
}

async function main(argv: string[]): Promise<number> {
  const log = (line: string) => console.log(line);
  const args = parseArgs(argv);
  const dir = path.resolve(args.dir ?? process.cwd());
  if (!existsSync(dir) || !statSync(dir).isDirectory()) {
    log(`El directorio ${dir} no existe.`);
    return 1;
  }
  const target = path.join(dir, ".env.local");

  log("Asistente de instalación de Agency Core (E12)");
  log("Herramientas:");
  const tools = checkTools();
  for (const tool of tools) log(`  [${tool.ok ? "ok" : "FALTA"}] ${tool.name}: ${tool.detail}`);
  if (tools.some((tool) => !tool.ok)) {
    log("Instala las herramientas que faltan y vuelve a ejecutar el comando.");
    return 1;
  }
  log(`Archivo de configuración: ${target} (fuera de Git; no se sube al repositorio)`);

  if (args.check) {
    if (!existsSync(target)) {
      log("No existe .env.local en ese directorio. Ejecuta el asistente sin --check.");
      return 1;
    }
    const values = parseEnvText(readFileSync(target, "utf8"));
    const result = checkLevel0(values);
    printResult(result, log);
    printChecklist(values, result, log);
    return result.ok ? 0 : 1;
  }

  const asker = createAsker();
  try {
    log("");
    log("1. Claves de nivel 0:");
    await ensureKeys(target, log);

    const current = existsSync(target) ? parseEnvText(readFileSync(target, "utf8")) : {};
    const updates: Record<string, string> = {};
    log("");
    log("2. Valores de arranque que no se generan:");
    if (!current.DATABASE_URL) {
      const value = await asker.ask("DATABASE_URL (Neon de la cuenta del cliente, con sslmode=require; no se muestra): ", { secret: true });
      if (value) updates.DATABASE_URL = value;
    }
    // El asistente instala con Postgres (Neon): fija el driver para que el arranque no dependa de DATABASE_URL.
    if (!current.DB_DRIVER) updates.DB_DRIVER = "postgres";
    if (!current.APP_URL) {
      const value = await asker.ask("APP_URL (URL HTTPS pública de la instancia, p. ej. https://ejemplo.com): ");
      if (value) updates.APP_URL = value;
    }
    if (Object.keys(updates).length > 0) {
      upsertEnvFile(target, updates);
      log(`Guardado en ${target}: ${Object.keys(updates).join(", ")}.`);
    }

    const values = parseEnvText(readFileSync(target, "utf8"));
    const result = checkLevel0(values);
    log("");
    log("3. Validación del arranque en live:");
    printResult(result, log);
    printChecklist(values, result, log);
    log("");
    log("Siguiente paso: cargar en Vercel (entorno Production, marcadas como sensibles) las variables de");
    log(".env.production.example que aparezcan arriba. Procedimiento completo: docs/deploy/checklist.md.");
    return result.ok ? 0 : 1;
  } finally {
    asker.close();
  }
}

// Ejecución directa (no al importar desde las pruebas).
if (process.argv[1]?.endsWith("setup-instance.ts")) {
  main(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
