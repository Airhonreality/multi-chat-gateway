import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { leerTokenQr, QR_TOKEN_FILE } from "./qr-token";

/** Temporales bajo ~/.cache/mcg-work (nunca en /tmp). */
const BASE = path.join(os.homedir(), ".cache", "mcg-work");
let carpeta: string;

beforeEach(() => {
  fs.mkdirSync(BASE, { recursive: true });
  carpeta = fs.mkdtempSync(path.join(BASE, "qr-token-web-"));
});

afterEach(() => {
  fs.rmSync(carpeta, { recursive: true, force: true });
});

describe("leerTokenQr", () => {
  it("lee el token del fichero qr-token de la carpeta de datos, sin espacios sobrantes", async () => {
    const ruta = path.join(carpeta, QR_TOKEN_FILE);
    fs.writeFileSync(ruta, "tok-de-prueba\n", { mode: 0o600 });
    fs.chmodSync(ruta, 0o600);
    expect(await leerTokenQr(carpeta)).toBe("tok-de-prueba");
  });

  it("sin fichero (gateway nunca arrancado o con otra carpeta de datos): null", async () => {
    expect(await leerTokenQr(carpeta)).toBeNull();
  });

  it("fichero vacío: null", async () => {
    const ruta = path.join(carpeta, QR_TOKEN_FILE);
    fs.writeFileSync(ruta, "  \n", { mode: 0o600 });
    fs.chmodSync(ruta, 0o600);
    expect(await leerTokenQr(carpeta)).toBeNull();
  });

  it("fichero legible por grupo u otros (0644): null, el token no se usa", async () => {
    const ruta = path.join(carpeta, QR_TOKEN_FILE);
    fs.writeFileSync(ruta, "tok-de-prueba", { mode: 0o644 });
    fs.chmodSync(ruta, 0o644);
    expect(await leerTokenQr(carpeta)).toBeNull();
  });
});
