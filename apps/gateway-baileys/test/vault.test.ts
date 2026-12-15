import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { SessionVault } from "../src/vault";
import { decrypt } from "../src/crypto";
import { esDesvinculacionConfirmada } from "../src/socket";

const KEY = Buffer.alloc(32, 7);

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function setup() {
  const root = mkdtempSync(path.join(tmpdir(), "vault-test-"));
  roots.push(root);
  const dir = path.join(root, "session");
  mkdirSync(dir);
  const file = path.join(root, "session.json.enc");
  return { dir, file, vault: new SessionVault(dir, file, KEY) };
}

describe("SessionVault", () => {
  it("100 snapshots concurrentes dejan un fichero legible con el último contenido", async () => {
    const { dir, file, vault } = setup();
    writeFileSync(path.join(dir, "creds.json"), "{}");
    await Promise.all(Array.from({ length: 100 }, () => vault.snapshot()));
    const bundle = JSON.parse(decrypt(KEY, readFileSync(file))) as Record<string, string>;
    expect(Object.keys(bundle)).toContain("creds.json");
    // No quedan temporales a medias.
    expect(readdirSync(path.dirname(file)).filter((n) => n.endsWith(".tmp"))).toEqual([]);
  });

  it("restore reconstruye el directorio desde la última foto", async () => {
    const { dir, file, vault } = setup();
    writeFileSync(path.join(dir, "creds.json"), "secreto");
    await vault.snapshot();
    const other = new SessionVault(`${dir}-restored`, file, KEY);
    await other.restore();
    expect(readFileSync(path.join(`${dir}-restored`, "creds.json"), "utf8")).toBe("secreto");
  });
});

describe("esDesvinculacionConfirmada", () => {
  it("conflicto con type device_removed es desvinculación", () => {
    const error = { data: { tag: "stream:error", attrs: {}, content: [{ tag: "conflict", attrs: { type: "device_removed" } }] } };
    expect(esDesvinculacionConfirmada(error)).toBe(true);
  });

  it("conflicto de otro tipo no es desvinculación: no se borra la sesión", () => {
    const error = { data: { tag: "stream:error", attrs: {}, content: [{ tag: "conflict", attrs: { type: "replaced" } }] } };
    expect(esDesvinculacionConfirmada(error)).toBe(false);
  });

  it("un 401 sin nodo conflict (fallo de autenticación) cuenta como desvinculación", () => {
    expect(esDesvinculacionConfirmada({ data: { reason: "401" } })).toBe(true);
    expect(esDesvinculacionConfirmada(undefined)).toBe(true);
  });
});
