import { randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import type * as http from "node:http";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config";
import type { Gateway } from "../src/gateway";
import {
  controlTokenPath,
  crearTokenControlSiFalta,
  leerTokenControl,
  registrarEstadoControl,
  tokenParaServidor,
} from "../src/control-token";
import { createServer } from "../src/server";
import { fakeLogger, makeHarness } from "./helpers";

/*
 * Token de control (D47): un único módulo crea y lee `<GATEWAY_DATA_DIR>/control-token`. Las rutas de control, la
 * configuración, el arranque y el lanzador (scripts/control-token.ts) usan ese módulo. Estas pruebas usan carpetas
 * temporales propias bajo TMPDIR: no tocan apps/gateway-baileys/data ni ninguna base o captura viva.
 */
const GW = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TSX = path.join(GW, "node_modules", ".bin", "tsx");
const CLI = path.join(GW, "scripts", "control-token.ts");
const REPO = path.resolve(GW, "..", "..");
// Root puede leer carpetas sin permiso: las pruebas de carpeta ilegible no se pueden simular y se saltan.
const esRoot = typeof process.getuid === "function" && process.getuid() === 0;

const carpetas: string[] = [];
const servidores: http.Server[] = [];
const VARIABLES_CONFIG = [
  "APP_URL",
  "GATEWAY_ID",
  "GATEWAY_SHARED_SECRET",
  "GATEWAY_ENCRYPTION_KEY",
  "GATEWAY_ORGANIZATION_ID",
  "GATEWAY_CHANNEL_ID",
  "GATEWAY_DATA_DIR",
  "GATEWAY_CONTROL_TOKEN",
];
let previas: Record<string, string | undefined> = {};

function carpetaTemporal(): string {
  const base = process.env.TMPDIR ?? tmpdir();
  mkdirSync(base, { recursive: true });
  const dir = mkdtempSync(path.join(base, "control-token-"));
  carpetas.push(dir);
  return dir;
}

function tokenNuevo(): string {
  return randomBytes(32).toString("base64url");
}

/** Escribe el token con el modo indicado. chmod explícito: el umask no decide el resultado de la prueba. */
function escribirToken(dir: string, contenido: string, modo = 0o600): string {
  mkdirSync(dir, { recursive: true });
  const ruta = controlTokenPath(dir);
  writeFileSync(ruta, contenido);
  chmodSync(ruta, modo);
  return ruta;
}

/** Variables de la configuración del gateway para loadConfig; se restauran al terminar cada prueba. */
function prepararConfig(dataDir: string, extra: Record<string, string> = {}): void {
  previas = {};
  for (const variable of VARIABLES_CONFIG) {
    previas[variable] = process.env[variable];
    delete process.env[variable];
  }
  Object.assign(
    process.env,
    {
      APP_URL: "http://127.0.0.1:9",
      GATEWAY_ID: "gw-prueba",
      GATEWAY_SHARED_SECRET: "secreto-prueba",
      GATEWAY_ENCRYPTION_KEY: randomBytes(32).toString("base64"),
      GATEWAY_ORGANIZATION_ID: "org-prueba",
      GATEWAY_CHANNEL_ID: "canal-prueba",
      GATEWAY_DATA_DIR: dataDir,
    },
    extra,
  );
}

async function arrancar(controlToken: string | null): Promise<string> {
  const h = makeHarness();
  const gateway = { qr: "QR-DE-PRUEBA" } as unknown as Gateway;
  const server = createServer(gateway, { controlToken, qrToken: null, history: h.service });
  servidores.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  return `http://127.0.0.1:${port}`;
}

function cli(orden: string, dir: string) {
  return spawnSync(TSX, [CLI, orden], {
    env: { PATH: process.env.PATH ?? "", GATEWAY_DATA_DIR: dir },
    encoding: "utf8",
    timeout: 30_000,
  });
}

afterEach(async () => {
  for (const server of servidores.splice(0)) await new Promise((resolve) => server.close(resolve));
  for (const variable of VARIABLES_CONFIG) {
    const valor = previas[variable];
    if (valor === undefined) delete process.env[variable];
    else process.env[variable] = valor;
  }
  for (const dir of carpetas.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("token de control: creación del fichero (D47)", () => {
  it("crear genera el token una vez: fichero regular 0600 con al menos 32 caracteres base64url", () => {
    const dir = path.join(carpetaTemporal(), "anidada", "data");
    expect(crearTokenControlSiFalta(dir)).toBe("creado");
    const ruta = controlTokenPath(dir);
    expect(statSync(ruta).mode & 0o777).toBe(0o600);
    const token = readFileSync(ruta, "utf8");
    expect(token.length).toBeGreaterThanOrEqual(32);
    expect(token).toMatch(/^[A-Za-z0-9_-]+$/);
  });

  it("crear no sobrescribe: la segunda llamada devuelve existente y el contenido no cambia", () => {
    const dir = carpetaTemporal();
    expect(crearTokenControlSiFalta(dir, () => "a".repeat(43))).toBe("creado");
    const ruta = controlTokenPath(dir);
    expect(crearTokenControlSiFalta(dir, () => "b".repeat(43))).toBe("existente");
    expect(readFileSync(ruta, "utf8")).toBe("a".repeat(43));
  });

  it("crear no toca un fichero existente con otros permisos: lo deja como está y la lectura lo rechaza", () => {
    const dir = carpetaTemporal();
    const ruta = escribirToken(dir, tokenNuevo(), 0o644);
    expect(crearTokenControlSiFalta(dir)).toBe("existente");
    expect(statSync(ruta).mode & 0o777).toBe(0o644);
    expect(leerTokenControl(dir)).toMatchObject({ estado: "no_utilizable", motivo: "permisos" });
  });

  it("el fichero queda ignorado por git (.gitignore:55)", () => {
    const r = spawnSync("git", ["check-ignore", "-q", "apps/gateway-baileys/data/control-token"], { cwd: REPO });
    expect(r.status).toBe(0);
  });
});

describe("token de control: lectura (D47)", () => {
  it("sin fichero el estado es ausente y no hay token para el servidor", () => {
    const dir = carpetaTemporal();
    const estado = leerTokenControl(dir);
    expect(estado).toMatchObject({ estado: "ausente" });
    expect(tokenParaServidor(estado)).toBeNull();
  });

  it("0600 con al menos 32 caracteres se lee; los espacios de los extremos no cuentan", () => {
    const dir = carpetaTemporal();
    const token = tokenNuevo();
    escribirToken(dir, `  ${token}\n`);
    expect(leerTokenControl(dir)).toEqual({ estado: "ok", archivo: controlTokenPath(dir), token });
  });

  it("32 caracteres es el mínimo: 31 no se usa", () => {
    const dir = carpetaTemporal();
    escribirToken(dir, "k".repeat(32));
    expect(leerTokenControl(dir)).toMatchObject({ estado: "ok", token: "k".repeat(32) });
    escribirToken(dir, "k".repeat(31));
    expect(leerTokenControl(dir)).toMatchObject({ estado: "no_utilizable", motivo: "longitud" });
  });

  it("permisos distintos de 0600 (0644): no se usa, motivo permisos, y el fichero no se cambia", () => {
    const dir = carpetaTemporal();
    const token = tokenNuevo();
    const ruta = escribirToken(dir, token, 0o644);
    expect(leerTokenControl(dir)).toMatchObject({ estado: "no_utilizable", motivo: "permisos" });
    expect(statSync(ruta).mode & 0o777).toBe(0o644);
    expect(readFileSync(ruta, "utf8")).toBe(token);
  });

  it("un enlace simbólico no se sigue: motivo no_regular", () => {
    const dir = carpetaTemporal();
    const fuera = escribirToken(carpetaTemporal(), tokenNuevo());
    mkdirSync(dir, { recursive: true });
    symlinkSync(fuera, controlTokenPath(dir));
    expect(leerTokenControl(dir)).toMatchObject({ estado: "no_utilizable", motivo: "no_regular" });
  });

  it("el aviso registra la ruta y el motivo, nunca el contenido del token", () => {
    const dir = carpetaTemporal();
    const token = tokenNuevo();
    escribirToken(dir, token, 0o644);
    const log = fakeLogger();
    registrarEstadoControl(leerTokenControl(dir), log);
    expect(log.warn).toHaveBeenCalledTimes(1);
    expect(log.warn.mock.calls[0]?.[1]).toBe("gateway.control_token_no_utilizable");
    expect(JSON.stringify(log.warn.mock.calls)).not.toContain(token);
  });
});

describe("token de control: configuración, rutas y lanzador (D47)", () => {
  it("loadConfig toma el token del fichero; la variable GATEWAY_CONTROL_TOKEN ya no cuenta", () => {
    const dir = carpetaTemporal();
    prepararConfig(dir, { GATEWAY_CONTROL_TOKEN: tokenNuevo() });
    expect(loadConfig().control).toMatchObject({ estado: "ausente" });
    const token = tokenNuevo();
    escribirToken(dir, token);
    expect(loadConfig().control).toMatchObject({ estado: "ok", token });
  });

  it("sin fichero, las rutas de control responden 503 aunque la variable exista", async () => {
    const dir = carpetaTemporal();
    prepararConfig(dir, { GATEWAY_CONTROL_TOKEN: tokenNuevo() });
    const base = await arrancar(tokenParaServidor(loadConfig().control));
    const r = await fetch(`${base}/api/gateway/history/status`, { headers: { authorization: `Bearer ${tokenNuevo()}` } });
    expect(r.status).toBe(503);
  });

  it("con fichero 0600 y Bearer válido la ruta de control deja de responder 503; Bearer incorrecto o sin cabecera → 401", async () => {
    const dir = carpetaTemporal();
    const token = tokenNuevo();
    escribirToken(dir, token);
    prepararConfig(dir);
    const base = await arrancar(tokenParaServidor(loadConfig().control));
    const ruta = `${base}/api/gateway/history/status`;
    expect((await fetch(ruta, { headers: { authorization: `Bearer ${token}` } })).status).toBe(200);
    expect((await fetch(ruta, { headers: { authorization: `Bearer ${tokenNuevo()}` } })).status).toBe(401);
    expect((await fetch(ruta)).status).toBe(401);
  });

  it("con permisos 0644 o con 31 caracteres la ruta responde 503 y no entrega nada", async () => {
    for (const [contenido, modo] of [
      [tokenNuevo(), 0o644],
      ["k".repeat(31), 0o600],
    ] as const) {
      const dir = carpetaTemporal();
      escribirToken(dir, contenido, modo);
      prepararConfig(dir);
      const base = await arrancar(tokenParaServidor(loadConfig().control));
      const r = await fetch(`${base}/api/gateway/history/status`, { headers: { authorization: `Bearer ${contenido}` } });
      expect(r.status).toBe(503);
      expect(await r.text()).not.toContain(contenido);
    }
  });

  it("un único lector: el lanzador y el gateway obtienen el mismo token del mismo fichero, y la ruta lo acepta", async () => {
    const dir = carpetaTemporal();
    const token = tokenNuevo();
    escribirToken(dir, token);
    prepararConfig(dir);
    const desdeLanzador = cli("leer", dir);
    expect(desdeLanzador.status).toBe(0);
    expect(desdeLanzador.stdout).toBe(token);
    expect(loadConfig().control).toMatchObject({ estado: "ok", token });
    const base = await arrancar(tokenParaServidor(loadConfig().control));
    const r = await fetch(`${base}/api/gateway/history/status`, {
      headers: { authorization: `Bearer ${desdeLanzador.stdout}` },
    });
    expect(r.status).toBe(200);
  });

  it("el lanzador no imprime nada en stdout si el token no es utilizable: el motivo va a stderr, sin contenido", () => {
    const dir = carpetaTemporal();
    const token = tokenNuevo();
    escribirToken(dir, token, 0o644);
    const r = cli("leer", dir);
    expect(r.status).not.toBe(0);
    expect(r.stdout).toBe("");
    expect(r.stderr).toMatch(/permisos/);
    expect(r.stderr).not.toContain(token);
  });

  it("el lanzador crea el token una sola vez con crear, y nunca escribe el token", () => {
    const dir = carpetaTemporal();
    const primera = cli("crear", dir);
    expect(primera.status).toBe(0);
    expect(primera.stdout).toMatch(/^creado:/);
    const token = readFileSync(controlTokenPath(dir), "utf8");
    expect(primera.stdout + primera.stderr).not.toContain(token);
    const segunda = cli("crear", dir);
    expect(segunda.stdout).toMatch(/^existente:/);
    expect(readFileSync(controlTokenPath(dir), "utf8")).toBe(token);
  });
});

describe("token de control: asegurar y casos límite (D47)", () => {
  it("asegurar crea el token si falta (salida 3), lo escribe en stdout y en la segunda llamada sale con 0 sin cambiarlo", () => {
    const dir = carpetaTemporal();
    const primera = cli("asegurar", dir);
    expect(primera.status).toBe(3);
    const token = readFileSync(controlTokenPath(dir), "utf8");
    expect(primera.stdout).toBe(token);
    expect(statSync(controlTokenPath(dir)).mode & 0o777).toBe(0o600);
    expect(token.length).toBeGreaterThanOrEqual(32);
    expect(primera.stderr).toMatch(/creado/);
    expect(primera.stderr).not.toContain(token);
    const segunda = cli("asegurar", dir);
    expect(segunda.status).toBe(0);
    expect(segunda.stdout).toBe(token);
    expect(segunda.stderr).toBe("");
    expect(readFileSync(controlTokenPath(dir), "utf8")).toBe(token);
  });

  it("asegurar nunca corrige un token existente que no es utilizable: se niega y lo deja como está", () => {
    const dir = carpetaTemporal();
    const ruta = escribirToken(dir, "k".repeat(31));
    const corto = cli("asegurar", dir);
    expect(corto.status).toBe(1);
    expect(corto.stdout).toBe("");
    expect(corto.stderr).toMatch(/32 caracteres/);
    expect(readFileSync(ruta, "utf8")).toBe("k".repeat(31));
    const otro = tokenNuevo();
    escribirToken(dir, otro, 0o644);
    const permisos = cli("asegurar", dir);
    expect(permisos.status).toBe(1);
    expect(permisos.stdout).toBe("");
    expect(permisos.stderr).toMatch(/permisos/);
    expect(statSync(ruta).mode & 0o777).toBe(0o644);
    expect(readFileSync(ruta, "utf8")).toBe(otro);
  });

  it("asegurar no sigue un enlace simbólico en lugar del token: se niega y no lo sustituye", () => {
    const dir = carpetaTemporal();
    const fuera = escribirToken(carpetaTemporal(), tokenNuevo());
    mkdirSync(dir, { recursive: true });
    symlinkSync(fuera, controlTokenPath(dir));
    const r = cli("asegurar", dir);
    expect(r.status).toBe(1);
    expect(r.stdout).toBe("");
    expect(r.stderr).toMatch(/no es un fichero normal/);
    expect(lstatSync(controlTokenPath(dir)).isSymbolicLink()).toBe(true);
  });

  it.skipIf(esRoot)("leer con la carpeta sin permiso de entrada devuelve ilegible y no toca nada", () => {
    const dir = carpetaTemporal();
    const token = tokenNuevo();
    escribirToken(dir, token);
    chmodSync(dir, 0o000);
    try {
      expect(leerTokenControl(dir)).toMatchObject({ estado: "no_utilizable", motivo: "ilegible" });
    } finally {
      chmodSync(dir, 0o700);
    }
    expect(readFileSync(controlTokenPath(dir), "utf8")).toBe(token);
  });

  it.skipIf(esRoot)("asegurar con la carpeta sin permiso de entrada se niega y no crea nada", () => {
    const dir = carpetaTemporal();
    chmodSync(dir, 0o000);
    try {
      const r = cli("asegurar", dir);
      expect(r.status).toBe(1);
      expect(r.stdout).toBe("");
    } finally {
      chmodSync(dir, 0o700);
    }
    expect(existsSyncSafe(controlTokenPath(dir))).toBe(false);
  });
});

/** true si la ruta existe; false también si no es accesible (la carpeta de la prueba puede estar sin permiso). */
function existsSyncSafe(ruta: string): boolean {
  try {
    return lstatSync(ruta, { throwIfNoEntry: false }) !== undefined;
  } catch {
    return false;
  }
}
