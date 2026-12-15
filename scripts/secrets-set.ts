/**
 * Guarda un secreto de nivel 1 por terminal, por el mismo camino que la pantalla de ajustes:
 * storeSecret (prueba del proveedor y, después, cifrado y auditoría en `secrets`).
 *
 *   pnpm secrets:set <nombre>             Pide la clave en la terminal, sin eco.
 *   pnpm secrets:set <nombre> --stdin     Lee la clave de la entrada estándar (una línea).
 *
 * La clave nunca es un argumento de línea de comandos y nunca se imprime: la salida solo lleva la
 * huella y el resultado. Para ai.openrouter.api_key también se asegura la conexión preset de
 * OpenRouter (id "openrouter") en app_settings.
 *
 * Entorno: DATABASE_URL y ENCRYPTION_MASTER_KEY, del entorno o de .env.local en la raíz del repo
 * (el mismo origen que usa la app). La organización es la de la instancia (propietario).
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createLiveContainer } from "../packages/db/src/live-container";
import { parseMasterKey } from "../packages/db/src/secrets-crypto";
import { storeSecret } from "../apps/web/src/lib/secrets/service";
import { secretProbesFromEnv } from "../apps/web/src/lib/secrets/probes";
import {
  SECRETS_SET_USAGE,
  ensureOpenRouterConnection,
  parseSecretsSetArgs,
  secretValueFromInput,
  summarizeSecretsSet,
} from "../apps/web/src/lib/secrets/cli";
import { AI_CONNECTIONS_KEY, type AiConnection } from "../apps/web/src/app/ajustes/ia/profiles";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ENV_FILE = path.join(REPO_ROOT, ".env.local");

/** Lee .env.local sin sobrescribir lo que ya esté en el entorno (mismo criterio que la app). */
function loadEnvLocal(): void {
  if (!existsSync(ENV_FILE)) return;
  for (const raw of readFileSync(ENV_FILE, "utf8").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const idx = line.indexOf("=");
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim();
    let value = line.slice(idx + 1).trim();
    if (/^(['"]).*\1$/.test(value)) value = value.slice(1, -1);
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

/** Entrada oculta: modo raw sin eco. Ni el valor ni sus caracteres se escriben en pantalla. */
function readHidden(prompt: string): Promise<string> {
  const stdin = process.stdin;
  if (!stdin.isTTY) return Promise.reject(new Error("No hay terminal interactiva. Usa --stdin."));
  process.stderr.write(prompt);
  return new Promise((resolve, reject) => {
    let buffer = "";
    const cleanup = () => {
      stdin.off("data", onData);
      stdin.setRawMode(false);
      stdin.pause();
    };
    const onData = (chunk: Buffer) => {
      for (const ch of chunk.toString("utf8")) {
        if (ch === "\r" || ch === "\n") {
          cleanup();
          process.stderr.write("\n");
          resolve(buffer);
          return;
        }
        if (ch === "\u0003") {
          cleanup();
          process.stderr.write("\n");
          reject(new Error("Cancelado."));
          return;
        }
        if (ch === "\u007f" || ch === "\b") buffer = buffer.slice(0, -1);
        else buffer += ch;
      }
    };
    stdin.setRawMode(true);
    stdin.setEncoding("utf8");
    stdin.resume();
    stdin.on("data", onData);
  });
}

function readStdin(): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    process.stdin.on("data", (c: Buffer) => chunks.push(c));
    process.stdin.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    process.stdin.on("error", reject);
  });
}

async function main(): Promise<number> {
  const parsed = parseSecretsSetArgs(process.argv.slice(2));
  if (parsed.kind === "help") {
    console.log(SECRETS_SET_USAGE);
    return 0;
  }
  if (parsed.kind === "error") {
    console.error(`Error: ${parsed.message}`);
    return 1;
  }

  loadEnvLocal();
  const databaseUrl = process.env.DATABASE_URL?.trim();
  const masterKeyText = process.env.ENCRYPTION_MASTER_KEY?.trim();
  if (!databaseUrl) return fail("falta DATABASE_URL (en el entorno o en .env.local).");
  if (!masterKeyText) return fail("falta ENCRYPTION_MASTER_KEY (en el entorno o en .env.local).");

  let input: string;
  try {
    input = parsed.fromStdin ? await readStdin() : await readHidden(`Valor de ${parsed.name} (no se muestra): `);
  } catch (error) {
    return fail(error instanceof Error ? error.message : "no se pudo leer el valor.");
  }
  const value = secretValueFromInput(input);
  if (!value.ok) return fail(value.message);

  const container = await createLiveContainer({ databaseUrl, masterKey: parseMasterKey(masterKeyText) });
  try {
    const owner = await container.instance.ownerContext();
    if (!owner) return fail("la instancia aún no tiene propietario. Completa la instalación antes de guardar secretos.");

    const outcome = await storeSecret(
      { secrets: container.secretsAdmin!, probes: secretProbesFromEnv(process.env) },
      { organizationId: owner.organizationId, membershipId: owner.membershipId, name: parsed.name, value: value.value },
    );
    if (!outcome.ok) {
      console.error(summarizeSecretsSet(parsed.name, { ok: false, reason: outcome.reason }));
      return 1;
    }
    console.log(summarizeSecretsSet(parsed.name, { ok: true, ...outcome }));

    if (parsed.name === "ai.openrouter.api_key") {
      const stored = await container.instance.getSetting<{ connections?: unknown }>(AI_CONNECTIONS_KEY);
      const list = Array.isArray(stored?.connections) ? (stored.connections as AiConnection[]) : [];
      const linked = ensureOpenRouterConnection(list, new Date());
      if (linked.added) {
        await container.instance.setSetting(AI_CONNECTIONS_KEY, { connections: linked.connections }, owner.membershipId);
        console.log("Conexión de OpenRouter registrada en los ajustes de IA.");
      }
    }
    return 0;
  } finally {
    await container.close();
  }
}

function fail(message: string): number {
  console.error(`Error: ${message}`);
  return 1;
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    // Un error de la base puede contener la URL de conexión: no se imprime tal cual.
    const text = error instanceof Error ? error.message : "error desconocido";
    const url = process.env.DATABASE_URL?.trim();
    console.error(`Error: ${url ? text.split(url).join("[DATABASE_URL]") : text}`);
    process.exitCode = 1;
  },
);
