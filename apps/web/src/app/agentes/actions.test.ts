import { beforeEach, describe, expect, it, vi } from "vitest";
import { strings } from "@/lib/strings";

/*
 * Acciones de /agentes con dependencias falsas. Se prueba el control de acceso (cada acción vuelve a
 * pasar adminGate), la validación de entrada con Zod, el rechazo de activar un flujo sin versión
 * publicada y el rechazo de habilitar una herramienta de escritura (lo aplica core).
 */

const gate = vi.hoisted(() => ({ value: { kind: "anonymous" } as Record<string, unknown> }));
const fakes = vi.hoisted(() => ({ value: null as unknown }));

vi.mock("@/lib/secrets/admin", () => ({
  adminGate: async () => gate.value,
  gateError: (g: { kind: string }) => (g.kind === "anonymous" ? "Inicia sesión para continuar." : "No tienes permiso para esta acción."),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("./deps", () => ({ depsDeGate: () => fakes.value }));

import {
  activarFlujoAction,
  deshabilitarHerramientaAction,
  desactivarFlujoAction,
  habilitarHerramientaAction,
} from "./actions";
import { ESTADO_INICIAL_ACCION } from "./state";

const T = strings.agentesPage;
const ORG = "org-1";

function form(valores: Record<string, string>): FormData {
  const datos = new FormData();
  for (const [k, v] of Object.entries(valores)) datos.set(k, v);
  return datos;
}

/** Dependencias falsas: un flujo publicado (`atencion`), otro sin versión y una fuente MCP con dos herramientas. */
function depsFalsas() {
  const motor = {
    activo: vi.fn(async () => null as string | null),
    activar: vi.fn(async (_slug: string) => undefined),
    desactivar: vi.fn(async () => undefined),
  };
  const fuente = {
    source: { id: "s1", name: "crm", kind: "mcp", config: {}, secretRefs: [{ campo: "token", secreto: "mcp.crm.token" }], enabled: true },
    tools: [
      { id: "t1", toolId: "mcp.crm.leer", inputSchema: { type: "object" }, readOnly: true, enabled: false },
      { id: "t2", toolId: "mcp.crm.escribir", inputSchema: { type: "object" }, readOnly: false, enabled: false },
    ],
  };
  const tools = {
    list: vi.fn(async () => [fuente]),
    getSource: vi.fn(async (_org: string, name: string) => (name === "crm" ? fuente : null)),
    saveSource: vi.fn(async () => fuente),
  };
  const flows = {
    list: vi.fn(async () => [
      { id: "f1", slug: "atencion", name: "Atención", latestVersion: 2 },
      { id: "f2", slug: null, name: "Borrador", latestVersion: null },
    ]),
    getPublishedVersion: vi.fn(async (_org: string, id: string) => (id === "f1" ? { id: "v", flowId: "f1", version: 2 } : null)),
  };
  return { organizationId: ORG, membershipId: "mem-1", motor, tools, flows, agents: {}, };
}

beforeEach(() => {
  gate.value = { kind: "anonymous" };
  fakes.value = depsFalsas();
});

describe("control de acceso de /agentes", () => {
  it("sin sesión: activar un flujo no toca nada", async () => {
    const deps = fakes.value as ReturnType<typeof depsFalsas>;
    const r = await activarFlujoAction(ESTADO_INICIAL_ACCION, form({ slug: "atencion" }));
    expect(r).toEqual({ ok: false, error: "Inicia sesión para continuar." });
    expect(deps.motor.activar).not.toHaveBeenCalled();
  });

  it("sin permiso admin:manage: desactivar y habilitar no tocan nada", async () => {
    gate.value = { kind: "forbidden" };
    const deps = fakes.value as ReturnType<typeof depsFalsas>;
    const d = await desactivarFlujoAction(ESTADO_INICIAL_ACCION, form({}));
    const h = await habilitarHerramientaAction(ESTADO_INICIAL_ACCION, form({ fuente: "crm", herramienta: "mcp.crm.leer" }));
    expect(d).toEqual({ ok: false, error: "No tienes permiso para esta acción." });
    expect(h).toEqual({ ok: false, error: "No tienes permiso para esta acción." });
    expect(deps.motor.desactivar).not.toHaveBeenCalled();
    expect(deps.tools.saveSource).not.toHaveBeenCalled();
  });
});

describe("validación de entrada", () => {
  beforeEach(() => {
    gate.value = { kind: "ok", session: { organizationId: ORG, membershipId: "mem-1" } };
  });

  it("rechaza un slug de flujo con forma no válida sin llamar al motor", async () => {
    const deps = fakes.value as ReturnType<typeof depsFalsas>;
    const r = await activarFlujoAction(ESTADO_INICIAL_ACCION, form({ slug: "Atención con espacios" }));
    expect(r).toEqual({ ok: false, error: T.invalidInput });
    expect(deps.motor.activar).not.toHaveBeenCalled();
  });

  it("rechaza un identificador de herramienta sin forma mcp.<fuente>.<nombre>", async () => {
    const deps = fakes.value as ReturnType<typeof depsFalsas>;
    const r = await habilitarHerramientaAction(ESTADO_INICIAL_ACCION, form({ fuente: "crm", herramienta: "leer" }));
    expect(r).toEqual({ ok: false, error: T.invalidInput });
    expect(deps.tools.saveSource).not.toHaveBeenCalled();
  });

  it("rechaza un nombre de fuente con mayúsculas", async () => {
    const r = await deshabilitarHerramientaAction(ESTADO_INICIAL_ACCION, form({ fuente: "CRM", herramienta: "mcp.crm.leer" }));
    expect(r).toEqual({ ok: false, error: T.invalidInput });
  });
});

describe("flujos", () => {
  beforeEach(() => {
    gate.value = { kind: "ok", session: { organizationId: ORG, membershipId: "mem-1" } };
  });

  it("activa un flujo publicado y lo reporta con su versión", async () => {
    const deps = fakes.value as ReturnType<typeof depsFalsas>;
    const r = await activarFlujoAction(ESTADO_INICIAL_ACCION, form({ slug: "atencion" }));
    expect(r).toEqual({ ok: true, detail: "Flujo atencion activo (versión 2). Sus respuestas irán como borrador." });
    expect(deps.motor.activar).toHaveBeenCalledWith("atencion");
  });

  it("rechaza activar un flujo sin versión publicada con un mensaje claro", async () => {
    const deps = fakes.value as ReturnType<typeof depsFalsas>;
    deps.flows.list.mockResolvedValueOnce([{ id: "f9", slug: "sin_version", name: "Sin versión", latestVersion: 1 }]);
    deps.flows.getPublishedVersion.mockResolvedValueOnce(null);
    const r = await activarFlujoAction(ESTADO_INICIAL_ACCION, form({ slug: "sin_version" }));
    expect(r).toEqual({ ok: false, error: "El flujo sin_version no tiene versión publicada. Publícalo con pnpm agentes flujos publicar antes de activarlo." });
    expect(deps.motor.activar).not.toHaveBeenCalled();
  });

  it("rechaza activar un flujo que no existe", async () => {
    const deps = fakes.value as ReturnType<typeof depsFalsas>;
    const r = await activarFlujoAction(ESTADO_INICIAL_ACCION, form({ slug: "no_existe" }));
    expect(r).toEqual({ ok: false, error: "No existe un flujo con el identificador no_existe." });
    expect(deps.motor.activar).not.toHaveBeenCalled();
  });

  it("desactiva el flujo activo", async () => {
    const deps = fakes.value as ReturnType<typeof depsFalsas>;
    const r = await desactivarFlujoAction(ESTADO_INICIAL_ACCION, form({}));
    expect(r).toEqual({ ok: true, detail: T.flujos.deactivated });
    expect(deps.motor.desactivar).toHaveBeenCalledTimes(1);
  });
});

describe("herramientas", () => {
  beforeEach(() => {
    gate.value = { kind: "ok", session: { organizationId: ORG, membershipId: "mem-1" } };
  });

  it("habilita una herramienta de solo lectura", async () => {
    const deps = fakes.value as ReturnType<typeof depsFalsas>;
    const r = await habilitarHerramientaAction(ESTADO_INICIAL_ACCION, form({ fuente: "crm", herramienta: "mcp.crm.leer" }));
    expect(r.ok).toBe(true);
    expect(deps.tools.saveSource).toHaveBeenCalledTimes(1);
    const entrada = (deps.tools.saveSource.mock.calls[0] as unknown as [string, { tools: Array<{ toolId: string; enabled: boolean }> }])[1];
    expect(entrada.tools.find((t) => t.toolId === "mcp.crm.leer")?.enabled).toBe(true);
  });

  it("rechaza habilitar una herramienta de escritura y no guarda nada", async () => {
    const deps = fakes.value as ReturnType<typeof depsFalsas>;
    const r = await habilitarHerramientaAction(ESTADO_INICIAL_ACCION, form({ fuente: "crm", herramienta: "mcp.crm.escribir" }));
    expect(r).toEqual({ ok: false, error: T.herramientas.writeRejected });
    expect(deps.tools.saveSource).not.toHaveBeenCalled();
  });

  it("rechaza una herramienta que no pertenece a la fuente indicada", async () => {
    const deps = fakes.value as ReturnType<typeof depsFalsas>;
    const r = await habilitarHerramientaAction(ESTADO_INICIAL_ACCION, form({ fuente: "crm", herramienta: "mcp.crm.inventada" }));
    expect(r).toEqual({ ok: false, error: T.herramientas.notFound });
    expect(deps.tools.saveSource).not.toHaveBeenCalled();
  });

  it("deshabilita una herramienta", async () => {
    const deps = fakes.value as ReturnType<typeof depsFalsas>;
    const r = await deshabilitarHerramientaAction(ESTADO_INICIAL_ACCION, form({ fuente: "crm", herramienta: "mcp.crm.leer" }));
    expect(r.ok).toBe(true);
    const entrada = (deps.tools.saveSource.mock.calls[0] as unknown as [string, { tools: Array<{ toolId: string; enabled: boolean }> }])[1];
    expect(entrada.tools.find((t) => t.toolId === "mcp.crm.leer")?.enabled).toBe(false);
  });
});
