import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { anadirIntervencion, leerDiario, NOMBRE_DIARIO } from "./diario";

// Carpetas de prueba fuera del repo y de /tmp (regla del proyecto): ~/.cache/mcg-work/pipeline-web-test/.
const RAIZ = path.join(os.homedir(), ".cache", "mcg-work", "pipeline-web-test");
let raiz = "";

beforeAll(() => {
  fs.mkdirSync(RAIZ, { recursive: true });
  raiz = fs.mkdtempSync(path.join(RAIZ, "diario-"));
});

afterAll(() => {
  fs.rmSync(raiz, { recursive: true, force: true });
});

function pasada(nombre: string): string {
  const carpeta = path.join(raiz, nombre);
  fs.mkdirSync(carpeta, { recursive: true });
  return carpeta;
}

describe("diario de intervenciones de la pasada (C10, diseño §6)", () => {
  it("una pasada sin diario se lee como ciclo automático: cero entradas", () => {
    expect(leerDiario(pasada("automatica"))).toEqual({ entradas: [], lineasNoValidas: 0 });
  });

  it("anadirIntervencion crea el diario con permisos 0600 y registra la intervención", () => {
    const carpeta = pasada("manual");
    const momento = new Date("2026-12-20T11:00:00.000Z");

    anadirIntervencion({ carpeta, motivo: "retoque de la base", momento });

    const archivo = path.join(carpeta, NOMBRE_DIARIO);
    expect(fs.statSync(archivo).mode & 0o777).toBe(0o600);
    expect(leerDiario(carpeta)).toEqual({
      entradas: [{ tipo: "manual", momento: "2026-12-20T11:00:00.000Z", motivo: "retoque de la base" }],
      lineasNoValidas: 0,
    });
  });

  it("cada intervención añade una línea: el diario crece y no reescribe lo anterior", () => {
    const carpeta = pasada("dos");
    anadirIntervencion({ carpeta, motivo: "primera", momento: new Date("2026-12-20T11:00:00Z") });
    anadirIntervencion({ carpeta, motivo: "segunda", momento: new Date("2026-12-20T11:05:00Z") });

    const leido = leerDiario(carpeta);
    expect(leido.entradas.map((e) => e.motivo)).toEqual(["primera", "segunda"]);
    expect(fs.readFileSync(path.join(carpeta, NOMBRE_DIARIO), "utf8").split("\n").filter(Boolean)).toHaveLength(2);
  });

  it("un motivo vacío no se registra y el diario queda como estaba", () => {
    const carpeta = pasada("vacio");
    expect(() => anadirIntervencion({ carpeta, motivo: " ", momento: new Date() })).toThrow(/motivo/);
    expect(fs.existsSync(path.join(carpeta, NOMBRE_DIARIO))).toBe(false);
  });
});
