import { expect, test } from "@playwright/test";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  KEY_NAMES,
  decideWrite,
  generateKeys,
  maskValue,
  runSetupKeys,
  type GeneratedKeys,
} from "../../../../scripts/setup-keys";

/* E12 · hallazgo A: scripts/setup-keys.ts genera claves aleatorias, no sobrescribe sin
   confirmación explícita y no imprime valores completos. */

const OLD_FIXED_AUTH_SECRET = "dev-auth-secret-do-not-use-in-production";
const OLD_FIXED_SETUP_TOKEN = "dev-setup-token";

function parseEnv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split("\n")) {
    if (!line || line.startsWith("#")) continue;
    const idx = line.indexOf("=");
    out[line.slice(0, idx)] = line.slice(idx + 1);
  }
  return out;
}

test.describe("E12 · generación de claves", () => {
  test("dos ejecuciones producen valores distintos en las tres claves", () => {
    const a = generateKeys();
    const b = generateKeys();
    for (const name of KEY_NAMES) {
      expect(a[name], name).not.toEqual(b[name]);
    }
  });

  test("formatos: clave maestra de 32 bytes en base64, secreto de 32 bytes, token hex de 64 caracteres", () => {
    const keys = generateKeys();
    expect(Buffer.from(keys.ENCRYPTION_MASTER_KEY, "base64")).toHaveLength(32);
    expect(Buffer.from(keys.AUTH_SECRET, "base64")).toHaveLength(32);
    expect(keys.SETUP_TOKEN).toMatch(/^[0-9a-f]{64}$/);
  });

  test("ya no aparecen los valores fijos anteriores", () => {
    const keys = generateKeys();
    expect(keys.AUTH_SECRET).not.toBe(OLD_FIXED_AUTH_SECRET);
    expect(keys.SETUP_TOKEN).not.toBe(OLD_FIXED_SETUP_TOKEN);
    expect(Buffer.from(keys.ENCRYPTION_MASTER_KEY, "base64").toString("utf8")).not.toContain("development");
  });

  test("la función de aleatoriedad inyectada se usa (no hay valores precalculados)", () => {
    const calls: number[] = [];
    const keys = generateKeys((size) => {
      calls.push(size);
      return Buffer.alloc(size, 0x2a);
    });
    expect(calls).toEqual([32, 32, 32]);
    expect(keys.SETUP_TOKEN).toBe("2a".repeat(32));
  });
});

test.describe("E12 · política de escritura", () => {
  test("sin archivo: crear", () => {
    expect(decideWrite(false, { force: false, confirmed: false })).toEqual({ action: "create" });
  });

  test("archivo existente sin --force: rechazar", () => {
    expect(decideWrite(true, { force: false, confirmed: true }).action).toBe("refuse");
  });

  test("archivo existente con --force pero sin confirmación: rechazar", () => {
    expect(decideWrite(true, { force: true, confirmed: false }).action).toBe("refuse");
  });

  test("archivo existente con --force y confirmación: sobrescribir", () => {
    expect(decideWrite(true, { force: true, confirmed: true })).toEqual({ action: "overwrite" });
  });
});

test.describe("E12 · ejecución sobre un archivo temporal", () => {
  let dir: string;
  test.beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "setup-keys-"));
  });
  test.afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  test("crea el archivo con permisos 0600, sin valores completos en la salida", async () => {
    const target = path.join(dir, ".env.local");
    const logs: string[] = [];
    const result = await runSetupKeys({
      target,
      force: false,
      confirm: async () => {
        throw new Error("no debe pedir confirmación si el archivo no existe");
      },
      log: (line) => logs.push(line),
    });
    expect(result.written).toBe(true);
    expect(statSync(target).mode & 0o777).toBe(0o600);

    const written = parseEnv(readFileSync(target, "utf8"));
    for (const name of KEY_NAMES) {
      expect(written[name], name).toBeTruthy();
      for (const line of logs) {
        expect(line, name).not.toContain(written[name]!);
      }
    }
    expect(logs.join("\n")).toContain(maskValue(written.AUTH_SECRET!));
  });

  test("no sobrescribe un archivo existente sin --force (y no pide confirmación)", async () => {
    const target = path.join(dir, ".env.local");
    writeFileSync(target, "DATABASE_URL=valor-del-titular\nAUTH_SECRET=previo\n");
    const before = readFileSync(target, "utf8");
    let asked = false;
    const result = await runSetupKeys({
      target,
      force: false,
      confirm: async () => {
        asked = true;
        return true;
      },
      log: () => {},
    });
    expect(result.written).toBe(false);
    expect(asked).toBe(false);
    expect(readFileSync(target, "utf8")).toBe(before);
  });

  test("--force sin confirmación no sobrescribe", async () => {
    const target = path.join(dir, ".env.local");
    writeFileSync(target, "AUTH_SECRET=previo\n");
    const result = await runSetupKeys({
      target,
      force: true,
      confirm: async () => false,
      log: () => {},
    });
    expect(result.written).toBe(false);
    expect(readFileSync(target, "utf8")).toBe("AUTH_SECRET=previo\n");
  });

  test("--force con confirmación sobrescribe con claves nuevas", async () => {
    const target = path.join(dir, ".env.local");
    writeFileSync(target, "AUTH_SECRET=previo\n");
    const result = await runSetupKeys({
      target,
      force: true,
      confirm: async () => true,
      log: () => {},
    });
    expect(result.written).toBe(true);
    const written = parseEnv(readFileSync(target, "utf8")) as GeneratedKeys;
    expect(written.AUTH_SECRET).not.toBe("previo");
    expect(written.AUTH_SECRET).not.toBe(OLD_FIXED_AUTH_SECRET);
  });
});

test.describe("E12 · maskValue", () => {
  test("solo muestra los últimos 4 caracteres y la longitud", () => {
    expect(maskValue("abcdefghijklmnop")).toBe("…mnop (16 caracteres)");
  });
});
