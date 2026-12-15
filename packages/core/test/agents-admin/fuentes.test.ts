import { describe, expect, it } from "vitest";
import type { AgentDefinition } from "@agency/contracts";
import {
  AgentesAdminError,
  crearAgente,
  descubrirHerramientas,
  habilitarHerramienta,
  publicarVersionAgente,
  registrarFuente,
  deshabilitarHerramienta,
} from "../../src";
import type { HerramientaDescubierta } from "../../src";
import { RECEPCIONISTA } from "../flows/fixtures";
import { ORG, entorno } from "./fakes";

const BUSCAR: HerramientaDescubierta = {
  id: "mcp.crm.buscar",
  descripcion: "Busca contactos",
  inputSchema: { type: "object", properties: { consulta: { type: "string" } }, required: ["consulta"] },
  readOnly: true,
};

const ACTUALIZAR: HerramientaDescubierta = {
  id: "mcp.crm.actualizar",
  inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
  readOnly: false,
};

function conHerramienta(base: AgentDefinition, herramienta: string): AgentDefinition {
  return { ...base, herramientas: [herramienta] as AgentDefinition["herramientas"] };
}

async function errorDe(promesa: Promise<unknown>): Promise<AgentesAdminError> {
  try {
    await promesa;
  } catch (e) {
    if (e instanceof AgentesAdminError) return e;
    throw e;
  }
  throw new Error("se esperaba un error");
}

describe("registrarFuente", () => {
  it("crea la fuente sin herramientas", async () => {
    const e = entorno();
    const salida = await registrarFuente(ORG, { name: "crm", kind: "mcp", config: { url: "https://x" } }, e.deps);
    expect(salida).toEqual({ fuente: "crm", creada: true, herramientas: 0 });
  });

  it("al actualizar conserva herramientas y referencias a secretos", async () => {
    const e = entorno([BUSCAR]);
    await registrarFuente(ORG, { name: "crm", kind: "mcp", config: { url: "https://a" } }, e.deps);
    await e.deps.tools.saveSource(ORG, {
      name: "crm",
      kind: "mcp",
      config: { url: "https://a" },
      secretRefs: [{ nombre: "token_crm" }],
      tools: [{ toolId: "mcp.crm.buscar", inputSchema: BUSCAR.inputSchema, readOnly: true, enabled: true }],
    });
    const salida = await registrarFuente(ORG, { name: "crm", kind: "mcp", config: { url: "https://b" } }, e.deps);
    expect(salida).toMatchObject({ creada: false, herramientas: 1 });
    const guardada = e.fuentes.repo.fuentes.get("crm");
    expect(guardada?.source.secretRefs).toEqual([{ nombre: "token_crm" }]);
    expect(guardada?.source.config).toEqual({ url: "https://b" });
  });
});

describe("descubrirHerramientas", () => {
  it("registra herramientas de solo lectura habilitadas y las de escritura deshabilitadas", async () => {
    const e = entorno([BUSCAR, ACTUALIZAR]);
    await registrarFuente(ORG, { name: "crm", kind: "mcp", config: {} }, e.deps);
    const informe = await descubrirHerramientas(ORG, "crm", e.deps);
    expect(informe.herramientas).toEqual([
      { id: "mcp.crm.buscar", readOnly: true, habilitada: true },
      { id: "mcp.crm.actualizar", readOnly: false, habilitada: false },
    ]);
    expect(informe.rechazadas).toEqual([]);
  });

  it("una herramienta de escritura no habilitada impide que un agente la use (HERRAMIENTA_INACTIVA)", async () => {
    const e = entorno([ACTUALIZAR]);
    await registrarFuente(ORG, { name: "crm", kind: "mcp", config: {} }, e.deps);
    await descubrirHerramientas(ORG, "crm", e.deps);
    const definicion = conHerramienta(RECEPCIONISTA, "mcp.crm.actualizar");
    const error = await errorDe(crearAgente(ORG, definicion, e.deps));
    expect(error.codigo).toBe("HERRAMIENTA_INACTIVA");
    expect(e.agentes.repo.create).not.toHaveBeenCalled();
  });

  it("no se puede habilitar una herramienta que no es de solo lectura", async () => {
    const e = entorno([ACTUALIZAR]);
    await registrarFuente(ORG, { name: "crm", kind: "mcp", config: {} }, e.deps);
    await descubrirHerramientas(ORG, "crm", e.deps);
    const error = await errorDe(habilitarHerramienta(ORG, "crm", "mcp.crm.actualizar", e.deps));
    expect(error.codigo).toBe("HERRAMIENTA_NO_SOLO_LECTURA");
  });

  it("habilitar una herramienta de solo lectura permite publicarla en un agente", async () => {
    const e = entorno([BUSCAR]);
    await registrarFuente(ORG, { name: "crm", kind: "mcp", config: {} }, e.deps);
    await descubrirHerramientas(ORG, "crm", e.deps);
    await deshabilitarHerramienta(ORG, "crm", "mcp.crm.buscar", e.deps);
    const definicion = conHerramienta(RECEPCIONISTA, "mcp.crm.buscar");
    expect((await errorDe(crearAgente(ORG, definicion, e.deps))).codigo).toBe("HERRAMIENTA_INACTIVA");

    await habilitarHerramienta(ORG, "crm", "mcp.crm.buscar", e.deps);
    const salida = await crearAgente(ORG, definicion, e.deps);
    expect(salida).toMatchObject({ id: "recepcionista", version: 1 });
  });

  it("rechaza con motivo las herramientas no soportadas y no las guarda", async () => {
    const conPatron: HerramientaDescubierta = {
      id: "mcp.crm.validar",
      inputSchema: { type: "object", properties: { codigo: { type: "string", pattern: "^A" } } },
      readOnly: true,
    };
    const deOtroServidor: HerramientaDescubierta = { id: "mcp.otro.buscar", inputSchema: { type: "object" }, readOnly: true };
    const e = entorno([BUSCAR, conPatron, deOtroServidor]);
    await registrarFuente(ORG, { name: "crm", kind: "mcp", config: {} }, e.deps);
    const informe = await descubrirHerramientas(ORG, "crm", e.deps);

    expect(informe.herramientas.map((h) => h.id)).toEqual(["mcp.crm.buscar"]);
    expect(informe.rechazadas.map((r) => r.nombre)).toEqual(["mcp.crm.validar", "mcp.otro.buscar"]);
    expect(informe.rechazadas[0]?.motivo).toContain("esquema no soportado");
    expect(informe.rechazadas[1]?.motivo).toContain("servidor");
    expect(e.fuentes.repo.fuentes.get("crm")?.tools.map((t) => t.toolId)).toEqual(["mcp.crm.buscar"]);
  });

  it("si el descubrimiento falla no deja la fuente a medias y no oculta la causa con datos de conexión", async () => {
    const e = entorno([], true);
    await registrarFuente(ORG, { name: "crm", kind: "mcp", config: { url: "https://x" } }, e.deps);
    const antes = e.fuentes.repo.saveSource.mock.calls.length;

    const error = await errorDe(descubrirHerramientas(ORG, "crm", e.deps));
    expect(error.codigo).toBe("FUENTE_DESCUBRIMIENTO_FALLIDO");
    expect(error.message).not.toContain("sk-secreto");
    expect(e.fuentes.repo.saveSource.mock.calls.length).toBe(antes);
    expect(e.fuentes.repo.fuentes.get("crm")?.tools).toEqual([]);
  });

  it("un fallo tras tener herramientas conserva las anteriores intactas", async () => {
    const primero = entorno([BUSCAR]);
    await registrarFuente(ORG, { name: "crm", kind: "mcp", config: {} }, primero.deps);
    await descubrirHerramientas(ORG, "crm", primero.deps);
    const segundo = { ...primero, deps: { ...primero.deps, discovery: entorno([], true).deps.discovery } };

    await errorDe(descubrirHerramientas(ORG, "crm", segundo.deps));
    expect(primero.fuentes.repo.fuentes.get("crm")?.tools.map((t) => t.toolId)).toEqual(["mcp.crm.buscar"]);
  });

  it("una fuente que no es MCP no admite descubrimiento", async () => {
    const e = entorno();
    await registrarFuente(ORG, { name: "ventas", kind: "http", config: {} }, e.deps);
    expect((await errorDe(descubrirHerramientas(ORG, "ventas", e.deps))).codigo).toBe("FUENTE_INVALIDA");
  });

  it("una fuente inexistente falla con FUENTE_NO_ENCONTRADA", async () => {
    const e = entorno();
    expect((await errorDe(descubrirHerramientas(ORG, "nada", e.deps))).codigo).toBe("FUENTE_NO_ENCONTRADA");
  });
});

describe("publicarVersionAgente con herramientas de fuentes", () => {
  it("un cambio de herramienta a una inexistente no publica nada", async () => {
    const e = entorno([BUSCAR]);
    await registrarFuente(ORG, { name: "crm", kind: "mcp", config: {} }, e.deps);
    await descubrirHerramientas(ORG, "crm", e.deps);
    await crearAgente(ORG, conHerramienta(RECEPCIONISTA, "mcp.crm.buscar"), e.deps);
    const cambio = conHerramienta(RECEPCIONISTA, "mcp.crm.inexistente");
    const error = await errorDe(publicarVersionAgente(ORG, "recepcionista", cambio, e.deps));
    expect(error.codigo).toBe("HERRAMIENTA_INEXISTENTE");
    expect(e.agentes.repo.publishVersion).not.toHaveBeenCalled();
  });
});
