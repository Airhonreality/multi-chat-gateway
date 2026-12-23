import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { decidirRecalculoCompletitud, estadoPorCompletitud, type DatosCompletitud } from "../src/history/completitud";
import { evaluarHuecos, MOTIVO_HUECO_SIN_RECUPERAR, TOLERANCIA_HUECO_SEGUNDOS, verificacionDeHuecos } from "../src/history/huecos";
import { HistoryStore } from "../src/history/store";

/** Chat de prueba con backfill antiguo completo y sin huecos registrados. Tiempos en segundos. */
function chat(extra: Partial<DatosCompletitud> = {}): DatosCompletitud {
  return {
    state: "complete",
    motivo: "completo_segun_whatsapp",
    completoBackfill: true,
    anclaSuperiorKey: null,
    anclaSuperiorTs: null,
    waConversationTs: null,
    newestTs: null,
    ...extra,
  };
}

const NEWEST = 1_700_000_000;

describe("R5: regla de huecos (evaluarHuecos)", () => {
  it("hueco real: WhatsApp conoce actividad posterior al último mensaje conocido, más allá de la tolerancia", () => {
    expect(evaluarHuecos({ waConversationTs: NEWEST + TOLERANCIA_HUECO_SEGUNDOS + 1, newestTs: NEWEST })).toEqual({ veredicto: "hueco" });
  });

  it("sin hueco: la actividad no supera el último mensaje conocido o queda dentro de la tolerancia", () => {
    expect(evaluarHuecos({ waConversationTs: NEWEST, newestTs: NEWEST })).toEqual({ veredicto: "sin_hueco" });
    expect(evaluarHuecos({ waConversationTs: NEWEST - 3600, newestTs: NEWEST })).toEqual({ veredicto: "sin_hueco" });
    expect(evaluarHuecos({ waConversationTs: NEWEST + TOLERANCIA_HUECO_SEGUNDOS, newestTs: NEWEST })).toEqual({ veredicto: "sin_hueco" });
  });

  it("sin datos: sin actividad de WhatsApp no hay nada que demostrar (no verificable, sin_datos_en_whatsapp)", () => {
    expect(evaluarHuecos({ waConversationTs: null, newestTs: NEWEST })).toEqual({
      veredicto: "no_verificable",
      motivo: "sin_datos_en_whatsapp",
    });
  });

  it("sin ancla: sin mensaje conocido no se puede comparar (no verificable, sin_ancla)", () => {
    expect(evaluarHuecos({ waConversationTs: NEWEST, newestTs: null })).toEqual({ veredicto: "no_verificable", motivo: "sin_ancla" });
  });

  it("verificacionDeHuecos: solo marca el no verificable de un chat con historial antiguo completo", () => {
    expect(verificacionDeHuecos({ waConversationTs: null, newestTs: null, completoBackfill: true })).toBe("sin_datos_en_whatsapp");
    expect(verificacionDeHuecos({ waConversationTs: NEWEST, newestTs: null, completoBackfill: true })).toBe("sin_ancla");
    expect(verificacionDeHuecos({ waConversationTs: null, newestTs: null, completoBackfill: false })).toBeNull();
    expect(verificacionDeHuecos({ waConversationTs: NEWEST + 600, newestTs: NEWEST, completoBackfill: true })).toBeNull();
  });
});

describe("R5: estado del chat con huecos (estadoPorCompletitud)", () => {
  it("un chat complete con hueco real pasa a partial con la causa ventana_sin_recuperar", () => {
    const decision = estadoPorCompletitud(chat({ waConversationTs: NEWEST + 600, newestTs: NEWEST }), false);
    expect(decision).toEqual({ state: "partial", motivo: MOTIVO_HUECO_SIN_RECUPERAR });
  });

  it("un chat recuperado (el mensaje más reciente conocido alcanza a WhatsApp) vuelve a complete", () => {
    const partido = chat({ state: "partial", motivo: MOTIVO_HUECO_SIN_RECUPERAR, waConversationTs: NEWEST + 600, newestTs: NEWEST });
    expect(estadoPorCompletitud(partido, false)).toEqual({ state: "partial", motivo: MOTIVO_HUECO_SIN_RECUPERAR });
    const recuperado = { ...partido, newestTs: NEWEST + 600 };
    expect(estadoPorCompletitud(recuperado, false)).toEqual({ state: "complete", motivo: "completo_segun_whatsapp" });
  });

  it("sin datos de WhatsApp el chat conserva su estado (no verificable no es un hueco)", () => {
    expect(estadoPorCompletitud(chat({ waConversationTs: null, newestTs: NEWEST }), false)).toEqual({
      state: "complete",
      motivo: "completo_segun_whatsapp",
    });
    expect(estadoPorCompletitud(chat({ waConversationTs: NEWEST + 600, newestTs: null }), false)).toEqual({
      state: "complete",
      motivo: "completo_segun_whatsapp",
    });
  });

  it("un hueco con un motivo de recuperación registrado conserva ese motivo (lo gestiona hayHuecoRegistrado)", () => {
    const registrado = chat({ state: "partial", motivo: "tope_profundidad", waConversationTs: NEWEST + 600, newestTs: NEWEST });
    expect(estadoPorCompletitud(registrado, false)).toBeNull();
  });

  it("recálculo único: un hueco detectado se aplica y una segunda pasada no cambia nada (idempotente)", () => {
    const datos = chat({ waConversationTs: NEWEST + 600, newestTs: NEWEST });
    const primera = decidirRecalculoCompletitud(datos, false);
    expect(primera).toEqual({ state: "partial", motivo: MOTIVO_HUECO_SIN_RECUPERAR });
    expect(decidirRecalculoCompletitud({ ...datos, ...primera }, false)).toEqual(primera);
  });
});

describe("R5: equivalencia, un historial sin huecos no cambia de estado", () => {
  it("con actividad de WhatsApp <= último mensaje conocido, el estado es idéntico al que daba D120 sin datos de huecos", () => {
    const estados: Array<Pick<DatosCompletitud, "state" | "motivo">> = [
      { state: "complete", motivo: "completo_segun_whatsapp" },
      { state: "partial", motivo: "limite_mensajes" },
      { state: "partial", motivo: "sin_ancla_valida" },
      { state: "partial", motivo: "sin_ancla_superior" },
      { state: "pending", motivo: null },
    ];
    const ventanas = [
      { waConversationTs: NEWEST, newestTs: NEWEST },
      { waConversationTs: NEWEST - 86_400, newestTs: NEWEST },
      { waConversationTs: NEWEST + TOLERANCIA_HUECO_SEGUNDOS, newestTs: NEWEST },
    ];
    for (const base of estados) {
      for (const completoBackfill of [true, false]) {
        for (const incidenciaHora of [true, false]) {
          const sinDatos = chat({ ...base, completoBackfill, waConversationTs: null, newestTs: null });
          const anterior = estadoPorCompletitud(sinDatos, incidenciaHora);
          for (const ventana of ventanas) {
            const conDatos = chat({ ...base, completoBackfill, ...ventana });
            expect(estadoPorCompletitud(conDatos, incidenciaHora)).toEqual(anterior);
            expect(decidirRecalculoCompletitud(conDatos, incidenciaHora)).toEqual(decidirRecalculoCompletitud(sinDatos, incidenciaHora));
          }
        }
      }
    }
  });
});

describe("R5: almacén (columnas y escritores)", () => {
  const RAIZ = path.join(os.homedir(), ".cache", "mcg-work", "r5", "pruebas");

  it("guarda la actividad de WhatsApp y el motivo no verificable en el chat, sin tocar su estado", () => {
    fs.mkdirSync(RAIZ, { recursive: true, mode: 0o700 });
    const dir = fs.mkdtempSync(path.join(RAIZ, "almacen-"));
    try {
      const store = new HistoryStore(path.join(dir, "history.sqlite"));
      store.ensureChat("chat-a", "individual", null);
      store.setChatState("chat-a", "complete", "completo_segun_whatsapp");
      store.setWaConversationTs("chat-a", NEWEST);
      store.setHuecosNoVerificables("chat-a", "sin_ancla");
      expect(store.getChat("chat-a")).toMatchObject({
        state: "complete",
        motivo: "completo_segun_whatsapp",
        waConversationTs: NEWEST,
        huecosNoVerificables: "sin_ancla",
      });
      store.setHuecosNoVerificables("chat-a", null);
      expect(store.getChat("chat-a")?.huecosNoVerificables).toBeNull();
      store.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
