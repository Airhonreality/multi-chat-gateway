import { describe, expect, it } from "vitest";
import type { AgentDefinition } from "@agency/contracts";
import { AgentesAdminError, crearAgente, publicarVersionAgente } from "../../src";
import { RECEPCIONISTA, RESOLVEDOR } from "../flows/fixtures";
import { ORG, entorno } from "./fakes";

function conHerramientas(base: AgentDefinition, herramientas: string[]): AgentDefinition {
  return { ...base, herramientas: herramientas as AgentDefinition["herramientas"] };
}

async function codigoDe(promesa: Promise<unknown>): Promise<string | null> {
  try {
    await promesa;
    return null;
  } catch (e) {
    return e instanceof AgentesAdminError ? e.codigo : "OTRO";
  }
}

describe("crearAgente", () => {
  it("crea el agente con la versión 1 cuando sus herramientas existen", async () => {
    const e = entorno();
    const salida = await crearAgente(ORG, RESOLVEDOR, e.deps);
    expect(salida).toMatchObject({ id: "resolvedor", version: 1, creada: true });
    expect(e.agentes.repo.create).toHaveBeenCalledTimes(1);
  });

  it("falla con HERRAMIENTA_INEXISTENTE y no crea ninguna versión", async () => {
    const e = entorno();
    const definicion = conHerramientas(RECEPCIONISTA, ["mcp.noexiste.buscar"]);
    expect(await codigoDe(crearAgente(ORG, definicion, e.deps))).toBe("HERRAMIENTA_INEXISTENTE");
    expect(e.agentes.repo.create).not.toHaveBeenCalled();
    expect(e.agentes.repo.agentes.size).toBe(0);
  });

  it("rechaza una herramienta de una fuente deshabilitada con HERRAMIENTA_INACTIVA", async () => {
    const e = entorno();
    await e.deps.tools.saveSource(ORG, {
      name: "crm",
      kind: "mcp",
      config: {},
      enabled: false,
      tools: [{ toolId: "mcp.crm.buscar", inputSchema: { type: "object" }, readOnly: true, enabled: true }],
    });
    const definicion = conHerramientas(RECEPCIONISTA, ["mcp.crm.buscar"]);
    expect(await codigoDe(crearAgente(ORG, definicion, e.deps))).toBe("HERRAMIENTA_INACTIVA");
    expect(e.agentes.repo.create).not.toHaveBeenCalled();
  });

  it("rechaza un nombre de agente ya usado con AGENTE_DUPLICADO", async () => {
    const e = entorno();
    await crearAgente(ORG, RECEPCIONISTA, e.deps);
    const otro = { ...RESOLVEDOR, id: "otro_id", nombre: RECEPCIONISTA.nombre };
    expect(await codigoDe(crearAgente(ORG, otro, e.deps))).toBe("AGENTE_DUPLICADO");
  });

  it("rechaza una definición que no cumple el contrato con AGENTE_INVALIDO y lista los problemas", async () => {
    const e = entorno();
    const invalido = { ...RECEPCIONISTA, maxPasos: 99 };
    const error = await crearAgente(ORG, invalido, e.deps).catch((x: unknown) => x);
    expect(error).toBeInstanceOf(AgentesAdminError);
    expect((error as AgentesAdminError).codigo).toBe("AGENTE_INVALIDO");
    expect(Array.isArray((error as AgentesAdminError).detalles)).toBe(true);
    expect(e.agentes.repo.create).not.toHaveBeenCalled();
  });
});

describe("publicarVersionAgente", () => {
  it("con herramienta inexistente falla y no crea versión", async () => {
    const e = entorno();
    await crearAgente(ORG, RESOLVEDOR, e.deps);
    const cambio = conHerramientas(RESOLVEDOR, ["mcp.noexiste.buscar"]);
    expect(await codigoDe(publicarVersionAgente(ORG, "resolvedor", cambio, e.deps))).toBe("HERRAMIENTA_INEXISTENTE");
    expect(e.agentes.repo.publishVersion).not.toHaveBeenCalled();
    expect((await e.agentes.repo.getPublishedVersion(ORG, "ag-1"))?.version).toBe(1);
  });

  it("con el mismo contenido no crea versión nueva", async () => {
    const e = entorno();
    await crearAgente(ORG, RESOLVEDOR, e.deps);
    const salida = await publicarVersionAgente(ORG, "resolvedor", RESOLVEDOR, e.deps);
    expect(salida).toMatchObject({ version: 1, creada: false });
    expect(e.agentes.repo.publishVersion).not.toHaveBeenCalled();
  });

  it("con un cambio publica la versión 2", async () => {
    const e = entorno();
    await crearAgente(ORG, RESOLVEDOR, e.deps);
    const cambio = { ...RESOLVEDOR, instrucciones: "Resuelve de otra forma: {{entrada.texto}}" };
    const salida = await publicarVersionAgente(ORG, "resolvedor", cambio, e.deps);
    expect(salida).toMatchObject({ version: 2, creada: true });
  });

  it("falla con AGENTE_ID_NO_COINCIDE si el id de la definición es otro", async () => {
    const e = entorno();
    await crearAgente(ORG, RESOLVEDOR, e.deps);
    expect(await codigoDe(publicarVersionAgente(ORG, "otro", RESOLVEDOR, e.deps))).toBe("AGENTE_ID_NO_COINCIDE");
  });

  it("falla con AGENTE_NO_ENCONTRADO si el agente no existe", async () => {
    const e = entorno();
    expect(await codigoDe(publicarVersionAgente(ORG, "resolvedor", RESOLVEDOR, e.deps))).toBe("AGENTE_NO_ENCONTRADO");
  });
});
