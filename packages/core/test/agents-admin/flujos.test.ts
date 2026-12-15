import { describe, expect, it } from "vitest";
import type { FlowDefinition } from "@agency/contracts";
import { AgentesAdminError, crearAgente, crearFlujo, publicarVersionFlujo } from "../../src";
import { FLUJO_EJEMPLO, REDACTOR, RECEPCIONISTA, RESOLVEDOR } from "../flows/fixtures";
import { ORG, entorno } from "./fakes";

async function publicarAgentesEjemplo(e: ReturnType<typeof entorno>): Promise<void> {
  await crearAgente(ORG, RECEPCIONISTA, e.deps);
  await crearAgente(ORG, RESOLVEDOR, e.deps);
  await crearAgente(ORG, REDACTOR, e.deps);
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

describe("crearFlujo / publicarVersionFlujo", () => {
  it("publica el flujo de ejemplo cuando todos sus agentes tienen versión publicada", async () => {
    const e = entorno();
    await publicarAgentesEjemplo(e);
    const salida = await crearFlujo(ORG, FLUJO_EJEMPLO, e.deps);
    expect(salida).toMatchObject({ id: "atencion", version: 1, creada: true });
  });

  it("con ciclo falla con FLUJO_INVALIDO y lista el problema CYCLE", async () => {
    const e = entorno();
    await publicarAgentesEjemplo(e);
    const ciclo: FlowDefinition = {
      ...FLUJO_EJEMPLO,
      aristas: [...FLUJO_EJEMPLO.aristas, { desde: "redaccion", hacia: "recepcion" }],
    };
    const error = await errorDe(crearFlujo(ORG, ciclo, e.deps));
    expect(error.codigo).toBe("FLUJO_INVALIDO");
    const problemas = error.detalles as Array<{ detalles: { codigo: string } }>;
    expect(problemas.some((p) => p.detalles.codigo === "CYCLE")).toBe(true);
    expect(e.flujos.repo.create).not.toHaveBeenCalled();
  });

  it("sin nodo final falla con FLUJO_INVALIDO y lista NO_FINAL_NODE", async () => {
    const e = entorno();
    await publicarAgentesEjemplo(e);
    const sinFinal: FlowDefinition = {
      ...FLUJO_EJEMPLO,
      nodos: FLUJO_EJEMPLO.nodos.map((n) => ({ ...n, final: false })),
    };
    const error = await errorDe(crearFlujo(ORG, sinFinal, e.deps));
    expect(error.codigo).toBe("FLUJO_INVALIDO");
    const problemas = error.detalles as Array<{ detalles: { codigo: string } }>;
    expect(problemas.map((p) => p.detalles.codigo)).toContain("NO_FINAL_NODE");
    expect(e.flujos.repo.create).not.toHaveBeenCalled();
  });

  it("con un agente sin versión publicada falla con VERSION_NO_PUBLICADA", async () => {
    const e = entorno();
    await publicarAgentesEjemplo(e);
    e.agentes.sembrarSinVersion("resolvedor", "Resolvedor en borrador");
    const error = await errorDe(crearFlujo(ORG, FLUJO_EJEMPLO, e.deps));
    expect(error.codigo).toBe("VERSION_NO_PUBLICADA");
    expect(e.flujos.repo.create).not.toHaveBeenCalled();
  });

  it("con un agente que no existe falla con AGENTE_NO_ENCONTRADO", async () => {
    const e = entorno();
    await crearAgente(ORG, RECEPCIONISTA, e.deps);
    const error = await errorDe(crearFlujo(ORG, FLUJO_EJEMPLO, e.deps));
    expect(error.codigo).toBe("AGENTE_NO_ENCONTRADO");
  });

  it("publicar el mismo flujo otra vez no crea versión nueva", async () => {
    const e = entorno();
    await publicarAgentesEjemplo(e);
    await crearFlujo(ORG, FLUJO_EJEMPLO, e.deps);
    const salida = await publicarVersionFlujo(ORG, "atencion", FLUJO_EJEMPLO, e.deps);
    expect(salida).toMatchObject({ version: 1, creada: false });
    expect(e.flujos.repo.publishVersion).not.toHaveBeenCalled();
  });

  it("publicar un cambio válido crea la versión 2", async () => {
    const e = entorno();
    await publicarAgentesEjemplo(e);
    await crearFlujo(ORG, FLUJO_EJEMPLO, e.deps);
    const cambio: FlowDefinition = { ...FLUJO_EJEMPLO, presupuestoMs: 20_000 };
    const salida = await publicarVersionFlujo(ORG, "atencion", cambio, e.deps);
    expect(salida).toMatchObject({ version: 2, creada: true });
  });
});
