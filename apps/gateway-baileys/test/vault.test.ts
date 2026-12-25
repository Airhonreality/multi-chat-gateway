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

  // Forma de Baileys 7.2+: data = el propio nodo conflict (o el primer hijo de stream:error).
  it("7.2+: conflict device_removed es desvinculación", () => {
    expect(esDesvinculacionConfirmada({ data: { tag: "conflict", attrs: { type: "device_removed" } } })).toBe(true);
  });

  it("7.2+: conflict de otro tipo llega como 401 y no borra la sesión", () => {
    expect(esDesvinculacionConfirmada({ data: { tag: "conflict", attrs: { type: "otro" } } })).toBe(false);
  });

  it("7.2+: el código 516 llega como 401 y se reintenta como antes", () => {
    expect(esDesvinculacionConfirmada({ data: { tag: "stream:error", attrs: { code: "516" }, content: undefined } })).toBe(false);
  });

  // Con hijos que no son conflict, el código del padre (516 o 401) no llega: no se confirma la desvinculación (no se borra la sesión).
  it("hijo que no es conflict (ack) con código de padre desconocido no borra la sesión", () => {
    expect(esDesvinculacionConfirmada({ data: { tag: "ack", attrs: {} } })).toBe(false);
    expect(esDesvinculacionConfirmada({ data: { tag: "xml-not-well-formed", attrs: {} } })).toBe(false);
  });

  it("un 401 sin hijos (el nodo mismo lleva el código) sigue siendo desvinculación", () => {
    expect(esDesvinculacionConfirmada({ data: { tag: "stream:error", attrs: { code: "401" } } })).toBe(true);
  });
});

describe("mapeo de desconexión de la librería (contrato con Baileys 7.3)", () => {
  // Protege la lógica de sesión: si la librería cambia el mapeo, la prueba avisa.
  it("un stream:error con conflict replaced es 440, con otro conflict es 401, 516 es 401", async () => {
    const { getErrorCodeFromStreamError } = await import("@whiskeysockets/baileys");
    const replaced = getErrorCodeFromStreamError({ tag: "stream:error", attrs: {}, content: [{ tag: "conflict", attrs: { type: "replaced" } }] } as never);
    const otro = getErrorCodeFromStreamError({ tag: "stream:error", attrs: {}, content: [{ tag: "conflict", attrs: { type: "otro" } }] } as never);
    const cod516 = getErrorCodeFromStreamError({ tag: "stream:error", attrs: { code: "516" }, content: undefined } as never);
    const sinCodigo = getErrorCodeFromStreamError({ tag: "stream:error", attrs: {}, content: [{ tag: "ack", attrs: {} }] } as never);
    expect(replaced.statusCode).toBe(440);
    expect(otro.statusCode).toBe(401);
    expect(cod516.statusCode).toBe(401);
    expect(sinCodigo.statusCode).toBe(408);
  });
});
