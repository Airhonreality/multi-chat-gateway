import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ejecutarCli } from "./cli";
import { leerDiario, NOMBRE_DIARIO } from "./diario";

// Carpetas de prueba fuera del repo y de /tmp (regla del proyecto): ~/.cache/mcg-work/pipeline-web-test/.
const RAIZ = path.join(os.homedir(), ".cache", "mcg-work", "pipeline-web-test");
const AHORA = new Date("2026-12-20T11:00:00.000Z");
let raiz = "";

beforeAll(() => {
  fs.mkdirSync(RAIZ, { recursive: true });
  raiz = fs.mkdtempSync(path.join(RAIZ, "cli-"));
});

afterAll(() => {
  fs.rmSync(raiz, { recursive: true, force: true });
});

describe("pipeline intervencion: registro de intervenciones en el diario de la pasada (C10)", () => {
  it("registra la intervención en el diario de la carpeta indicada", () => {
    const carpeta = path.join(raiz, "registro");
    fs.mkdirSync(carpeta, { recursive: true });

    const res = ejecutarCli(["intervencion", "--pasada", carpeta, "--motivo", "retoque de la base"], AHORA);

    expect(res.codigo).toBe(0);
    expect(leerDiario(carpeta).entradas).toEqual([
      { tipo: "manual", momento: "2026-12-20T11:00:00.000Z", motivo: "retoque de la base" },
    ]);
    expect(fs.existsSync(path.join(carpeta, NOMBRE_DIARIO))).toBe(true);
  });

  it("sin --motivo no registra nada y devuelve el uso", () => {
    const carpeta = path.join(raiz, "sin-motivo");
    fs.mkdirSync(carpeta, { recursive: true });

    const res = ejecutarCli(["intervencion", "--pasada", carpeta], AHORA);

    expect(res.codigo).toBe(2);
    expect(res.mensaje).toMatch(/--motivo/);
    expect(fs.existsSync(path.join(carpeta, NOMBRE_DIARIO))).toBe(false);
  });

  it("un motivo vacío devuelve error y no toca el diario", () => {
    const carpeta = path.join(raiz, "vacio");
    fs.mkdirSync(carpeta, { recursive: true });

    const res = ejecutarCli(["intervencion", "--pasada", carpeta, "--motivo", "   "], AHORA);

    expect(res.codigo).toBe(1);
    expect(res.mensaje).toMatch(/motivo/);
    expect(fs.existsSync(path.join(carpeta, NOMBRE_DIARIO))).toBe(false);
  });

  it("un comando desconocido devuelve el uso con código 2", () => {
    expect(ejecutarCli(["informe"], AHORA).codigo).toBe(2);
    expect(ejecutarCli([], AHORA).codigo).toBe(2);
  });
});
