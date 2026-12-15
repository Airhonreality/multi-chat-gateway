import { describe, expect, it, vi } from "vitest";
import { CLAVE_FLUJO_ACTIVO } from "@agency/core";
import { crearFlujosTurno, elegirModeloBarato, leerFlujoActivo, type DependenciasFlujos } from "./flujos";
import { abrirFuenteMcpParaTurno } from "./flujos-mcp";

/* Selección del flujo activo, elección de modelo de prueba y fuentes MCP del turno (sin red ni base). */

const modelo = (id: string, input: number | null, output: number | null, tools = true) => ({
  id,
  name: id,
  contextLength: null,
  inputUsdPerMTok: input,
  outputUsdPerMTok: output,
  supportsTools: tools,
});

describe("elegirModeloBarato", () => {
  it("prefiere el gratuito que admite herramientas y descarta los que no las admiten", () => {
    const elegido = elegirModeloBarato([
      modelo("caro", 5, 15),
      modelo("sin-herramientas-gratis", 0, 0, false),
      modelo("barato", 0.1, 0.2),
      modelo("gratis", 0, 0),
    ]);
    expect(elegido?.id).toBe("gratis");
  });

  it("devuelve null si ningún modelo admite herramientas con precio conocido", () => {
    expect(elegirModeloBarato([modelo("x", null, null), modelo("y", 0, 0, false)])).toBeNull();
  });
});

function depsSinFlujo(activo: unknown): DependenciasFlujos {
  return {
    db: {} as DependenciasFlujos["db"],
    instance: {
      getSetting: vi.fn(async (clave: string) => (clave === CLAVE_FLUJO_ACTIVO ? activo : null)),
      setSetting: vi.fn(),
      addAiProfiles: vi.fn(),
    } as unknown as DependenciasFlujos["instance"],
    secretos: { get: vi.fn() },
    catalog: {} as DependenciasFlujos["catalog"],
    projects: {} as DependenciasFlujos["projects"],
    documents: {} as DependenciasFlujos["documents"],
    clock: { now: () => new Date("2026-12-15T10:00:00Z") },
    timers: { start: () => ({ elapsed: new Promise<void>(() => undefined), cancel: () => undefined }) },
    fetch: vi.fn() as unknown as DependenciasFlujos["fetch"],
    entorno: {},
  };
}

describe("selección del flujo activo", () => {
  it("leerFlujoActivo: sin ajuste o con slug vacío no hay flujo activo", async () => {
    expect(await leerFlujoActivo(depsSinFlujo(null).instance)).toBeNull();
    expect(await leerFlujoActivo(depsSinFlujo({ slug: "" }).instance)).toBeNull();
    expect(await leerFlujoActivo(depsSinFlujo({ slug: "atencion" }).instance)).toBe("atencion");
  });

  it("sin flujo activo el selector responde sin_flujo y no toca la base", async () => {
    const deps = depsSinFlujo(null);
    const seleccion = await crearFlujosTurno(deps).seleccionar("org-1");
    expect(seleccion).toEqual({ kind: "sin_flujo" });
  });

  it("flujo activo con error de base: fallback con motivo seguro, sin lanzar", async () => {
    const deps = depsSinFlujo({ slug: "atencion" });
    deps.db = { select: () => {
      throw new Error("conexión con la base rechazada: postgres://usuario:secreto@host");
    } } as unknown as DependenciasFlujos["db"];
    const seleccion = await crearFlujosTurno(deps).seleccionar("org-1");
    expect(seleccion).toMatchObject({ kind: "fallback", motivo: "No se pudo preparar el flujo activo" });
    expect(JSON.stringify(seleccion)).not.toContain("secreto");
  });
});

describe("fuentes MCP del turno", () => {
  const entradaHerramienta = { id: "mcp.docs.buscar", readOnly: true };

  it("sin variables de entorno: la fuente se omite con motivo y no se conecta", async () => {
    const resultado = await abrirFuenteMcpParaTurno(
      {
        nombre: "docs",
        config: { transporte: "http", url: "https://ejemplo.invalido/mcp", cabeceras: [{ cabecera: "Authorization", desdeEntorno: "DOCS_TOKEN" }] },
        habilitadas: [entradaHerramienta],
      },
      { entorno: {} },
    );
    expect(resultado).toEqual({ kind: "omitida", motivo: "Faltan variables de entorno: DOCS_TOKEN" });
  });

  it("una herramienta de escritura habilitada no se expone: queda omitida con motivo", async () => {
    const resultado = await abrirFuenteMcpParaTurno(
      {
        nombre: "docs",
        config: { transporte: "http", url: "https://ejemplo.invalido/mcp", cabeceras: [] },
        habilitadas: [{ id: "mcp.docs.borrar", readOnly: false }],
      },
      { entorno: {} },
    );
    expect(resultado).toEqual({ kind: "omitida", motivo: "No hay herramientas de solo lectura habilitadas" });
  });
});
