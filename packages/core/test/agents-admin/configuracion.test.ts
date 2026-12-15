import { describe, expect, it } from "vitest";
import { AgentesAdminError, aplicarConfiguracion, planificarConfiguracion, registrarFuente, descubrirHerramientas } from "../../src";
import type { PlanConfiguracion } from "../../src";
import { FLUJO_EJEMPLO, REDACTOR, RECEPCIONISTA, RESOLVEDOR } from "../flows/fixtures";
import { ORG, entorno, escrituras, type Entorno } from "./fakes";

const DOCUMENTO = {
  agentes: [RECEPCIONISTA, RESOLVEDOR, REDACTOR],
  flujos: [FLUJO_EJEMPLO],
  fuentes: [],
};

function accionDe(plan: PlanConfiguracion, tipo: string, id: string) {
  return plan.acciones.find((a) => a.tipo === tipo && a.id === id)?.accion;
}

describe("planificarConfiguracion", () => {
  it("un documento nuevo produce crear para cada agente y flujo, sin escribir nada", async () => {
    const e = entorno();
    const plan = await planificarConfiguracion(ORG, DOCUMENTO, e.deps);
    expect(accionDe(plan, "agente", "recepcionista")).toBe("crear");
    expect(accionDe(plan, "flujo", "atencion")).toBe("crear");
    expect(plan.tieneErrores).toBe(false);
    expect(plan.ejecutado).toBe(false);
    expect(escrituras(e)).toBe(0);
  });

  it("un agente con herramienta inexistente es un error del plan", async () => {
    const e = entorno();
    const malo = { ...RESOLVEDOR, herramientas: ["mcp.noexiste.buscar"] };
    const plan = await planificarConfiguracion(ORG, { agentes: [malo], flujos: [], fuentes: [] }, e.deps);
    expect(accionDe(plan, "agente", "resolvedor")).toBe("error");
    expect(plan.acciones[0]?.problemas[0]?.codigo).toBe("HERRAMIENTA_INEXISTENTE");
    expect(plan.tieneErrores).toBe(true);
  });
});

describe("aplicarConfiguracion", () => {
  it("por defecto es dry-run: devuelve el plan y no escribe", async () => {
    const e = entorno();
    const plan = await aplicarConfiguracion(ORG, DOCUMENTO, e.deps);
    expect(plan.modo).toBe("dry-run");
    expect(plan.ejecutado).toBe(false);
    expect(escrituras(e)).toBe(0);
  });

  it("aplicar crea los elementos y, al repetirlo, el plan es sin cambios (idempotencia)", async () => {
    const e = entorno();
    const primera = await aplicarConfiguracion(ORG, DOCUMENTO, e.deps, { modo: "aplicar" });
    expect(primera.ejecutado).toBe(true);
    expect(accionDe(primera, "flujo", "atencion")).toBe("crear");
    const escriturasTrasPrimera = escrituras(e);
    expect(escriturasTrasPrimera).toBe(4);

    const segunda = await aplicarConfiguracion(ORG, DOCUMENTO, e.deps, { modo: "aplicar" });
    expect(segunda.acciones.every((a) => a.accion === "sin_cambios")).toBe(true);
    expect(escrituras(e)).toBe(escriturasTrasPrimera);
    expect((await e.agentes.repo.getPublishedVersion(ORG, "ag-1"))?.version).toBe(1);
  });

  it("un cambio en un agente publica su nueva versión sin tocar el resto", async () => {
    const e = entorno();
    await aplicarConfiguracion(ORG, DOCUMENTO, e.deps, { modo: "aplicar" });
    const cambiado = {
      ...DOCUMENTO,
      agentes: [RECEPCIONISTA, { ...RESOLVEDOR, instrucciones: "Otra instrucción: {{entrada.texto}}" }, REDACTOR],
    };
    const plan = await aplicarConfiguracion(ORG, cambiado, e.deps, { modo: "aplicar" });
    expect(accionDe(plan, "agente", "resolvedor")).toBe("nueva_version");
    expect(plan.acciones.find((a) => a.id === "resolvedor")?.version).toBe(2);
    expect(plan.acciones.find((a) => a.id === "redactor")?.accion).toBe("sin_cambios");
  });

  it("con errores en el plan lanza CONFIGURACION_CON_ERRORES y no escribe ni un elemento", async () => {
    const e = entorno();
    const documento = {
      agentes: [RECEPCIONISTA, { ...RESOLVEDOR, herramientas: ["mcp.noexiste.buscar"] }, REDACTOR],
      flujos: [FLUJO_EJEMPLO],
      fuentes: [],
    };
    const error = await aplicarConfiguracion(ORG, documento, e.deps, { modo: "aplicar" }).catch((x: unknown) => x);
    expect(error).toBeInstanceOf(AgentesAdminError);
    expect((error as AgentesAdminError).codigo).toBe("CONFIGURACION_CON_ERRORES");
    expect(escrituras(e)).toBe(0);
  });

  it("un flujo que referencia un agente fuera del documento y sin publicar falla en el plan", async () => {
    const e = entorno();
    const plan = await planificarConfiguracion(ORG, { agentes: [], flujos: [FLUJO_EJEMPLO], fuentes: [] }, e.deps);
    expect(accionDe(plan, "flujo", "atencion")).toBe("error");
    expect(plan.acciones[0]?.problemas[0]?.codigo).toBe("AGENTE_NO_ENCONTRADO");
  });

  it("una fuente del documento se crea y, al repetirla, queda sin cambios", async () => {
    const e = entorno();
    const documento = { agentes: [], flujos: [], fuentes: [{ name: "crm", kind: "mcp", config: { url: "https://x" } }] };
    const primera = await aplicarConfiguracion(ORG, documento, e.deps, { modo: "aplicar" });
    expect(accionDe(primera, "fuente", "crm")).toBe("crear");
    const segunda = await aplicarConfiguracion(ORG, documento, e.deps, { modo: "aplicar" });
    expect(accionDe(segunda, "fuente", "crm")).toBe("sin_cambios");
  });

  it("un documento con forma inválida lanza CONFIGURACION_INVALIDA", async () => {
    const e = entorno();
    const error = await aplicarConfiguracion(ORG, { agentes: "no es una lista" }, e.deps).catch((x: unknown) => x);
    expect((error as AgentesAdminError).codigo).toBe("CONFIGURACION_INVALIDA");
  });
});

describe("dry-run frente a fuentes con herramientas", () => {
  it("el plan de un documento que cambia una fuente no escribe en las fuentes", async () => {
    const e: Entorno = entorno([{ id: "mcp.crm.buscar", inputSchema: { type: "object" }, readOnly: true }]);
    await registrarFuente(ORG, { name: "crm", kind: "mcp", config: { url: "a" } }, e.deps);
    await descubrirHerramientas(ORG, "crm", e.deps);
    const antes = e.fuentes.repo.saveSource.mock.calls.length;

    const plan = await planificarConfiguracion(
      ORG,
      { agentes: [], flujos: [], fuentes: [{ name: "crm", kind: "mcp", config: { url: "b" } }] },
      e.deps,
    );
    expect(accionDe(plan, "fuente", "crm")).toBe("actualizar");
    expect(e.fuentes.repo.saveSource.mock.calls.length).toBe(antes);
  });
});
