import { randomBytes } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import path from "node:path";

/**
 * Genera las claves de nivel 0 con aleatoriedad criptográfica (E12, hallazgo A).
 *
 * - Cada ejecución produce valores distintos. Nunca hay valores fijos.
 * - No sobrescribe un .env.local existente salvo con `--force` y una confirmación explícita.
 * - No imprime valores completos: solo los últimos 4 caracteres y la longitud.
 */

export const KEY_NAMES = ["ENCRYPTION_MASTER_KEY", "AUTH_SECRET", "SETUP_TOKEN"] as const;
export type KeyName = (typeof KEY_NAMES)[number];
export type GeneratedKeys = Record<KeyName, string>;

type Random = (size: number) => Buffer;

/** 32 bytes aleatorios por clave. La clave maestra AES-256 necesita exactamente 32 bytes. */
export function generateKeys(random: Random = randomBytes): GeneratedKeys {
  return {
    ENCRYPTION_MASTER_KEY: random(32).toString("base64"),
    AUTH_SECRET: random(32).toString("base64"),
    SETUP_TOKEN: random(32).toString("hex"),
  };
}

/** Representación segura para consola: nunca el valor completo. */
export function maskValue(value: string): string {
  return `…${value.slice(-4)} (${value.length} caracteres)`;
}

export function renderEnvFile(keys: GeneratedKeys): string {
  const header = [
    "# Generado por scripts/setup-keys.ts. No versionar (ignorado por .gitignore).",
    "# Si cambias ENCRYPTION_MASTER_KEY, los secretos de nivel 1 cifrados con la clave anterior dejan de descifrarse.",
  ];
  const lines = KEY_NAMES.map((name) => `${name}=${keys[name]}`);
  return [...header, ...lines, ""].join("\n");
}

export type WriteDecision =
  | { action: "create" }
  | { action: "overwrite" }
  | { action: "refuse"; reason: string };

/**
 * Decide si se puede escribir el archivo. Sobrescribir exige las dos cosas: `force` y `confirmed`.
 */
export function decideWrite(exists: boolean, opts: { force: boolean; confirmed: boolean }): WriteDecision {
  if (!exists) return { action: "create" };
  if (!opts.force) {
    return {
      action: "refuse",
      reason: "El archivo ya existe. No se sobrescribe. Para reemplazarlo: --force y confirmación explícita.",
    };
  }
  if (!opts.confirmed) {
    return { action: "refuse", reason: "Sobrescritura cancelada: no se confirmó." };
  }
  return { action: "overwrite" };
}

export interface RunOptions {
  target: string;
  force: boolean;
  /** Pide confirmación al usuario. Solo se llama si el archivo existe y se pidió --force. */
  confirm: () => Promise<boolean>;
  log: (line: string) => void;
  random?: Random;
}

export interface RunResult {
  written: boolean;
  decision: WriteDecision;
}

export async function runSetupKeys(opts: RunOptions): Promise<RunResult> {
  const exists = existsSync(opts.target);
  const confirmed = exists && opts.force ? await opts.confirm() : false;
  const decision = decideWrite(exists, { force: opts.force, confirmed });
  if (decision.action === "refuse") {
    opts.log(decision.reason);
    return { written: false, decision };
  }

  const keys = generateKeys(opts.random);
  // 0600: solo el usuario que ejecuta el script puede leer las claves.
  writeFileSync(opts.target, renderEnvFile(keys), { mode: 0o600 });
  opts.log(`Escrito ${opts.target} (modo 0600). Valores (solo huella):`);
  for (const name of KEY_NAMES) {
    opts.log(`  ${name}: ${maskValue(keys[name])}`);
  }
  opts.log("Guarda ENCRYPTION_MASTER_KEY en un gestor de contraseñas. Sin ella no se recuperan los secretos de nivel 1.");
  return { written: true, decision };
}

// Se ejecuta desde la raíz del repositorio (`pnpm setup:keys`): el destino es .env.local de la raíz.
const DEFAULT_TARGET = path.resolve(process.cwd(), ".env.local");

function parseArgs(argv: string[]): { target: string; force: boolean } {
  const idx = argv.indexOf("--target");
  const target = idx >= 0 && argv[idx + 1] ? path.resolve(argv[idx + 1]!) : DEFAULT_TARGET;
  return { target, force: argv.includes("--force") };
}

async function askConfirmation(target: string): Promise<boolean> {
  if (!process.stdin.isTTY) return false;
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await rl.question(
      `Esto reemplaza ${target} y las claves actuales dejarán de servir para los secretos cifrados. Escribe SOBRESCRIBIR para continuar: `,
    );
    return answer.trim() === "SOBRESCRIBIR";
  } finally {
    rl.close();
  }
}

// Ejecución directa (no al importar desde las pruebas).
if (process.argv[1]?.endsWith("setup-keys.ts")) {
  const { target, force } = parseArgs(process.argv.slice(2));
  runSetupKeys({
    target,
    force,
    confirm: () => askConfirmation(target),
    log: (line) => console.log(line),
  }).then((result) => {
    if (!result.written) process.exitCode = 1;
  });
}
