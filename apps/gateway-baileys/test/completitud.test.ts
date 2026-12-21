import { describe, expect, it } from "vitest";
import {
  MOTIVOS_RECUPERACION,
  decidirRecalculoCompletitud,
  estadoPorCompletitud,
  hayHuecoRegistrado,
  tieneTrafico,
  type DatosCompletitud,
} from "../src/history/completitud";

/** Chat de prueba. Por defecto, pending sin backfill completo y sin tráfico. */
function chat(extra: Partial<DatosCompletitud> = {}): DatosCompletitud {
  return { state: "pending", motivo: null, completoBackfill: false, anclaSuperiorKey: null, anclaSuperiorTs: null, ...extra };
}

describe("completitud de un chat (D120)", () => {
  it("(c) cada motivo de la lista cerrada, en partial, es un hueco registrado", () => {
    for (const motivo of MOTIVOS_RECUPERACION) {
      if (motivo === "sin_ancla_superior") continue;
      expect(hayHuecoRegistrado(chat({ state: "partial", motivo, anclaSuperiorTs: 1000 }))).toBe(true);
    }
  });

  it("la marca sin_ancla_superior sin tráfico no es un hueco; con tráfico sí", () => {
    expect(hayHuecoRegistrado(chat({ state: "partial", motivo: "sin_ancla_superior", anclaSuperiorTs: null }))).toBe(false);
    expect(hayHuecoRegistrado(chat({ state: "partial", motivo: "sin_ancla_superior", anclaSuperiorTs: 1000 }))).toBe(true);
  });

  it("un motivo fuera de la lista (backfill) o un estado que no es partial no es un hueco", () => {
    expect(hayHuecoRegistrado(chat({ state: "partial", motivo: "sin_ancla_valida" }))).toBe(false);
    expect(hayHuecoRegistrado(chat({ state: "complete", motivo: "completo_segun_whatsapp" }))).toBe(false);
  });

  it("(a) un chat silencioso con backfill completo queda complete", () => {
    expect(estadoPorCompletitud(chat({ state: "partial", motivo: "sin_ancla_superior", completoBackfill: true }), false)).toEqual({
      state: "complete",
      motivo: "completo_segun_whatsapp",
    });
  });

  it("(b) sin backfill completo la completitud no decide: el estado se conserva", () => {
    expect(estadoPorCompletitud(chat({ state: "partial", motivo: "limite_mensajes", completoBackfill: false }), false)).toBeNull();
  });

  it("un hueco registrado conserva partial aunque el backfill esté completo", () => {
    expect(estadoPorCompletitud(chat({ state: "partial", motivo: "tope_profundidad", completoBackfill: true, anclaSuperiorTs: 5 }), false)).toBeNull();
  });

  it("con mensajes en cuarentena de hora, un chat con backfill completo queda partial con hora_invalida (D71)", () => {
    expect(estadoPorCompletitud(chat({ completoBackfill: true }), true)).toEqual({ state: "partial", motivo: "hora_invalida" });
  });

  it("tieneTrafico mira la ancla superior en cualquiera de sus dos campos", () => {
    expect(tieneTrafico(chat())).toBe(false);
    expect(tieneTrafico(chat({ anclaSuperiorKey: "{}" }))).toBe(true);
    expect(tieneTrafico(chat({ anclaSuperiorTs: 7 }))).toBe(true);
  });
});

describe("recálculo único de la completitud (D120, pura)", () => {
  it("(e) aplicarlo dos veces da el mismo resultado: la segunda pasada no cambia nada", () => {
    const casos: Array<[DatosCompletitud, boolean]> = [
      [chat({ state: "partial", motivo: "sin_ancla_superior", completoBackfill: true }), false],
      [chat({ state: "partial", motivo: "sin_ancla_superior", completoBackfill: false }), false],
      [chat({ state: "partial", motivo: "ancla_inferior_no_encontrada", completoBackfill: true, anclaSuperiorTs: 9 }), false],
      [chat({ state: "partial", motivo: "limite_mensajes", completoBackfill: false }), false],
      [chat({ state: "complete", motivo: "completo_segun_whatsapp", completoBackfill: true }), true],
      [chat({ state: "pendiente_de_red", motivo: "sin_bloque_on_demand" }), false],
    ];
    for (const [datos, incidencia] of casos) {
      const primera = decidirRecalculoCompletitud(datos, incidencia);
      const segunda = decidirRecalculoCompletitud({ ...datos, ...primera }, incidencia);
      expect(segunda).toEqual(primera);
    }
  });

  it("sin huecos registrados: completo_backfill = 1 da complete; el resto conserva su estado", () => {
    expect(decidirRecalculoCompletitud(chat({ state: "partial", motivo: "sin_ancla_superior", completoBackfill: true }), false)).toEqual({
      state: "complete",
      motivo: "completo_segun_whatsapp",
    });
    expect(decidirRecalculoCompletitud(chat({ state: "partial", motivo: "limite_mensajes" }), false)).toEqual({
      state: "partial",
      motivo: "limite_mensajes",
    });
  });

  it("una marca de armado sin tráfico y sin backfill completo vuelve a sin_ancla_valida (el motivo de la mayoría antes de U4)", () => {
    expect(decidirRecalculoCompletitud(chat({ state: "partial", motivo: "sin_ancla_superior" }), false)).toEqual({
      state: "partial",
      motivo: "sin_ancla_valida",
    });
  });

  it("un hueco recuperado no degrada: complete con backfill completo se mantiene", () => {
    expect(decidirRecalculoCompletitud(chat({ state: "complete", motivo: "completo_segun_whatsapp", completoBackfill: true }), false)).toEqual({
      state: "complete",
      motivo: "completo_segun_whatsapp",
    });
  });
});
