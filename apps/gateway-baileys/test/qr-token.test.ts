import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { escribirTokenQr, generarTokenQr, prepararTokenQr, QR_TOKEN_FILE, type RegistroTokenQr } from "../src/qr-token";

/** Temporales bajo ~/.cache/mcg-work (nunca en /tmp). */
const BASE = path.join(os.homedir(), ".cache", "mcg-work");
let carpeta: string;

beforeEach(() => {
  fs.mkdirSync(BASE, { recursive: true });
  carpeta = fs.mkdtempSync(path.join(BASE, "qr-token-"));
});

afterEach(() => {
  fs.rmSync(carpeta, { recursive: true, force: true });
});

function registroEnMemoria(): { registro: RegistroTokenQr; mensajes: unknown[] } {
  const mensajes: unknown[] = [];
  const registro: RegistroTokenQr = {
    error: (obj, msg) => {
      mensajes.push(obj, msg);
    },
  };
  return { registro, mensajes };
}

describe("generarTokenQr", () => {
  it("genera 256 bits en base64url y cambia en cada arranque", () => {
    const a = generarTokenQr();
    const b = generarTokenQr();
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(b).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(a).not.toBe(b);
  });
});

describe("escribirTokenQr", () => {
  it("escribe el token en la carpeta de datos con permisos 0600 y sin dejar temporales", () => {
    const ruta = escribirTokenQr(carpeta, "T".repeat(43));
    expect(ruta).toBe(path.join(carpeta, QR_TOKEN_FILE));
    expect(fs.readFileSync(ruta, "utf8")).toBe("T".repeat(43));
    expect(fs.statSync(ruta).mode & 0o777).toBe(0o600);
    expect(fs.readdirSync(carpeta)).toEqual([QR_TOKEN_FILE]);
  });

  it("sustituye un token anterior y deja 0600 aunque el fichero previo tuviera permisos abiertos", () => {
    const ruta = path.join(carpeta, QR_TOKEN_FILE);
    fs.writeFileSync(ruta, "viejo", { mode: 0o644 });
    fs.chmodSync(ruta, 0o644);
    escribirTokenQr(carpeta, "nuevo-token");
    expect(fs.readFileSync(ruta, "utf8")).toBe("nuevo-token");
    expect(fs.statSync(ruta).mode & 0o777).toBe(0o600);
  });

  it("crea la carpeta de datos si no existe", () => {
    const anidada = path.join(carpeta, "sub", "datos");
    const ruta = escribirTokenQr(anidada, "x".repeat(43));
    expect(fs.readFileSync(ruta, "utf8")).toBe("x".repeat(43));
  });
});

describe("prepararTokenQr", () => {
  it("genera el token, lo escribe y lo devuelve", () => {
    const { registro, mensajes } = registroEnMemoria();
    const token = prepararTokenQr(carpeta, registro, () => "A".repeat(43));
    expect(token).toBe("A".repeat(43));
    expect(fs.readFileSync(path.join(carpeta, QR_TOKEN_FILE), "utf8")).toBe(token);
    expect(mensajes).toEqual([]);
  });

  it("si no puede escribir el fichero devuelve null (la ruta del QR responde 503) y registra sin el token", () => {
    const bloqueo = path.join(carpeta, "no-es-carpeta");
    fs.writeFileSync(bloqueo, "x");
    const { registro, mensajes } = registroEnMemoria();
    const secreto = "S".repeat(43);
    expect(prepararTokenQr(path.join(bloqueo, "datos"), registro, () => secreto)).toBeNull();
    expect(mensajes).toHaveLength(2);
    expect(JSON.stringify(mensajes)).not.toContain(secreto);
  });
});
