import { describe, expect, it } from "vitest";
import { detalleAgente, listarFlujos, type AgentesDeps } from "./service";

/* Lectura de /agentes con dependencias falsas: historial de versiones y flujo activo. */

const ORG = "org-1";
const definicion = {
  id: "clasificador",
  nombre: "Clasificador",
  modelo: { conexionId: "openrouter", rol: "generador", nombreModelo: "modelo-x" },
};

function depsFalsas(activo: string | null): AgentesDeps {
  const versiones = new Map<number, { id: string; agentId: string; version: number; config: unknown; contentHash: string }>([
    [1, { id: "a1", agentId: "ag1", version: 1, config: definicion, contentHash: "h1" }],
    [2, { id: "a2", agentId: "ag1", version: 2, config: definicion, contentHash: "h2" }],
  ]);
  return {
    organizationId: ORG,
    membershipId: null,
    agents: {
      create: async () => {
        throw new Error("no usado");
      },
      publishVersion: async () => {
        throw new Error("no usado");
      },
      getPublishedVersion: async () => versiones.get(2) ?? null,
      getVersion: async (_org: string, _agente: string, version: number) => versiones.get(version) ?? null,
      list: async () => [{ id: "ag1", slug: "clasificador", name: "Clasificador", latestVersion: 2 }],
    } as unknown as AgentesDeps["agents"],
    flows: {
      list: async () => [
        { id: "f1", slug: "atencion", name: "Atención", latestVersion: 1 },
        { id: "f2", slug: "otro", name: "Otro", latestVersion: 1 },
      ],
      getPublishedVersion: async () => ({ id: "v", flowId: "f", version: 1 }),
    } as unknown as AgentesDeps["flows"],
    tools: {} as AgentesDeps["tools"],
    motor: {
      activo: async () => activo,
      activar: async () => undefined,
      desactivar: async () => undefined,
    },
  };
}

describe("detalleAgente", () => {
  it("muestra la configuración publicada y el historial, marcando la versión publicada", async () => {
    const detalle = await detalleAgente(depsFalsas(null), "clasificador");
    expect(detalle?.version).toBe(2);
    expect(detalle?.config).toEqual(definicion);
    expect(detalle?.historial).toEqual([
      { version: 2, actual: true },
      { version: 1, actual: false },
    ]);
  });

  it("devuelve null si no existe un agente con ese slug", async () => {
    expect(await detalleAgente(depsFalsas(null), "no_existe")).toBeNull();
  });
});

describe("listarFlujos", () => {
  it("marca como activo solo el flujo cuyo slug coincide con el flujo activo", async () => {
    const panel = await listarFlujos(depsFalsas("atencion"));
    expect(panel.activo).toBe("atencion");
    expect(panel.filas.map((f) => [f.slug, f.activo])).toEqual([
      ["atencion", true],
      ["otro", false],
    ]);
  });
});
