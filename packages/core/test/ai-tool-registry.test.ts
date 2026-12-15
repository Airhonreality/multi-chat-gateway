import { describe, expect, it } from "vitest";
import type { ToolDefinition } from "@agency/contracts";
import { createToolRegistry, internalToolProvider, validateAgainstSchema, type ToolProvider } from "../src";
import { fakeTimers, fakeInternalProvider } from "./flows/fixtures";

const BASE: ToolDefinition = {
  id: "interna.eco",
  origen: "interna",
  descripcion: "Devuelve lo que recibe",
  inputSchema: {
    type: "object",
    properties: { texto: { type: "string", minLength: 1, maxLength: 10 }, veces: { type: "integer", minimum: 1, maximum: 3 } },
    required: ["texto"],
    additionalProperties: false,
  },
  readOnly: true,
  timeoutMs: 200,
  maxResultBytes: 512,
};

const TIMERS = fakeTimers(200); // Todo plazo de 200 ms o menos vence de inmediato.
const NUNCA_TIMERS = fakeTimers(0); // Ningún plazo vence.

function registroCon(def: Partial<ToolDefinition>, handler: (args: unknown) => unknown, timers = NUNCA_TIMERS) {
  const provider = fakeInternalProvider<void>([{ ...BASE, ...def }], (_id, args) => handler(args));
  return createToolRegistry([provider], { timers });
}

describe("registro: construcción", () => {
  it("rechaza ids duplicados dentro de un proveedor", () => {
    const provider = fakeInternalProvider<void>([BASE, BASE], () => 1);
    expect(() => createToolRegistry([provider], { timers: NUNCA_TIMERS })).toThrow(/duplicada/);
  });

  it("rechaza ids duplicados entre proveedores", () => {
    const a = fakeInternalProvider<void>([BASE], () => 1);
    const b = fakeInternalProvider<void>([BASE], () => 2);
    expect(() => createToolRegistry([a, b], { timers: NUNCA_TIMERS })).toThrow(/duplicada/);
  });

  it("rechaza una herramienta cuyo origen no coincide con el del proveedor", () => {
    const provider: ToolProvider<void> = {
      origen: "mcp",
      list: () => [BASE],
      call: async () => ({ ok: true, value: 1 }),
    };
    expect(() => createToolRegistry([provider], { timers: NUNCA_TIMERS })).toThrow(/no pertenece al origen/);
  });

  it("rechaza una definición fuera del contrato (tiempo máximo cero)", () => {
    expect(() => createToolRegistry([fakeInternalProvider<void>([{ ...BASE, timeoutMs: 0 }], () => 1)], { timers: NUNCA_TIMERS })).toThrow();
  });

  it("lista las definiciones de todos los proveedores", () => {
    const a = fakeInternalProvider<void>([BASE], () => 1);
    const registro = createToolRegistry([a], { timers: NUNCA_TIMERS });
    expect(registro.list().map((d) => d.id)).toEqual(["interna.eco"]);
    expect(registro.has("interna.eco")).toBe(true);
    expect(registro.has("interna.otra")).toBe(false);
  });
});

describe("registro: llamadas", () => {
  it("devuelve UNKNOWN_TOOL para un id no registrado", async () => {
    const registro = registroCon({}, () => 1);
    expect(await registro.call("interna.nada", {}, undefined)).toMatchObject({ ok: false, code: "UNKNOWN_TOOL" });
  });

  it("rechaza argumentos que no cumplen el JSON Schema, sin llamar al proveedor", async () => {
    let llamadas = 0;
    const registro = registroCon({}, () => {
      llamadas += 1;
      return 1;
    });
    expect(await registro.call("interna.eco", {}, undefined)).toMatchObject({ ok: false, code: "INVALID_ARGUMENTS" });
    expect(await registro.call("interna.eco", { texto: "ok", extra: true }, undefined)).toMatchObject({ ok: false, code: "INVALID_ARGUMENTS" });
    expect(await registro.call("interna.eco", { texto: "ok", veces: 9 }, undefined)).toMatchObject({ ok: false, code: "INVALID_ARGUMENTS" });
    expect(await registro.call("interna.eco", { texto: "ok", veces: 1.5 }, undefined)).toMatchObject({ ok: false, code: "INVALID_ARGUMENTS" });
    expect(llamadas).toBe(0);
  });

  it("entrega los argumentos válidos al proveedor y marca el resultado como no confiable", async () => {
    const registro = registroCon({}, (args) => ({ eco: args }));
    const out = await registro.call("interna.eco", { texto: "hola", veces: 2 }, undefined);
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.value).toEqual({ eco: { texto: "hola", veces: 2 } });
    expect(out.meta).toEqual(expect.objectContaining({ id: "interna.eco", origen: "interna", untrusted: true }));
    expect(out.meta.bytes).toBeGreaterThan(0);
  });

  it("aplica el tiempo máximo de la definición", async () => {
    const provider: ToolProvider<void> = {
      origen: "interna",
      list: () => [BASE],
      call: () => new Promise(() => {}), // nunca responde
    };
    const registro = createToolRegistry([provider], { timers: TIMERS });
    expect(await registro.call("interna.eco", { texto: "x" }, undefined)).toMatchObject({ ok: false, code: "TOOL_TIMEOUT" });
  });

  it("rechaza un resultado que supera el tope de bytes", async () => {
    const registro = registroCon({ maxResultBytes: 256 }, () => ({ texto: "x".repeat(1000) }));
    expect(await registro.call("interna.eco", { texto: "x" }, undefined)).toMatchObject({ ok: false, code: "RESULT_TOO_LARGE" });
  });

  it("serializa bigint como cadena y no falla por ellos", async () => {
    const registro = registroCon({}, () => ({ precio: 120_000n }));
    const out = await registro.call("interna.eco", { texto: "x" }, undefined);
    expect(out.ok).toBe(true);
  });

  it("devuelve RESULT_NOT_SERIALIZABLE para valores con ciclos", async () => {
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    const registro = registroCon({}, () => circular);
    expect(await registro.call("interna.eco", { texto: "x" }, undefined)).toMatchObject({ ok: false, code: "RESULT_NOT_SERIALIZABLE" });
  });

  it("convierte un fallo del proveedor en TOOL_FAILED sin filtrar el error", async () => {
    const provider: ToolProvider<void> = {
      origen: "interna",
      list: () => [BASE],
      call: async () => {
        throw new Error("secreto interno: cadena de conexión");
      },
    };
    const out = await createToolRegistry([provider], { timers: NUNCA_TIMERS }).call("interna.eco", { texto: "x" }, undefined);
    expect(out).toMatchObject({ ok: false, code: "TOOL_FAILED" });
    expect(JSON.stringify(out)).not.toContain("secreto");
  });
});

describe("validación de JSON Schema (subconjunto)", () => {
  const esquema = BASE.inputSchema;

  it("acepta un objeto que cumple el esquema", () => {
    expect(validateAgainstSchema(esquema, { texto: "ok" })).toEqual([]);
  });

  it("cuenta longitudes en puntos de código, no en unidades UTF-16", () => {
    expect(validateAgainstSchema(esquema, { texto: "🙂".repeat(10) })).toEqual([]);
    expect(validateAgainstSchema(esquema, { texto: "🙂".repeat(11) })).not.toEqual([]);
  });

  it("valida enum, items y minItems dentro de arrays y objetos anidados", () => {
    const anidado = {
      type: "object" as const,
      properties: {
        modo: { type: "string" as const, enum: ["a", "b"] },
        lista: { type: "array" as const, minItems: 1, items: { type: "number" as const, exclusiveMinimum: 0 } },
      },
      required: ["modo", "lista"],
      additionalProperties: false,
    };
    expect(validateAgainstSchema(anidado, { modo: "a", lista: [1, 2] })).toEqual([]);
    expect(validateAgainstSchema(anidado, { modo: "c", lista: [1] })).not.toEqual([]);
    expect(validateAgainstSchema(anidado, { modo: "a", lista: [] })).not.toEqual([]);
    expect(validateAgainstSchema(anidado, { modo: "a", lista: [0] })).not.toEqual([]);
  });

  it("rechaza NaN e infinitos como number", () => {
    const n = { type: "number" as const };
    expect(validateAgainstSchema(n, Number.NaN)).not.toEqual([]);
    expect(validateAgainstSchema(n, Number.POSITIVE_INFINITY)).not.toEqual([]);
  });
});

describe("herramientas internas en el registro", () => {
  it("expone las cinco herramientas como origen interna, solo lectura y con límites", () => {
    const registro = createToolRegistry([internalToolProvider], { timers: NUNCA_TIMERS });
    const defs = registro.list();
    expect(defs.map((d) => d.id).sort()).toEqual([
      "interna.catalog_get",
      "interna.catalog_search",
      "interna.docs_search",
      "interna.project_status",
      "interna.quote_preview",
    ]);
    for (const d of defs) {
      expect(d.origen).toBe("interna");
      expect(d.readOnly).toBe(true);
      expect(d.timeoutMs).toBeGreaterThan(0);
      expect(d.maxResultBytes).toBeGreaterThan(0);
    }
  });
});
