import { describe, expect, it } from "vitest";
import { CODIGO_LIMITE, SendGuard, clasificarErrorDeEnvio, codigoHttpDeError, topeDiarioDesdeEntorno, TOPE_DIARIO_POR_DEFECTO } from "../src/send-guard";

/** Error con la forma de Boom que devuelve Baileys: `output.statusCode`. */
const boom = (statusCode: number, message = "error de envío") => Object.assign(new Error(message), { output: { statusCode } });

describe("pacing de envíos", () => {
  it("el retardo cae entre 1,5 y 4 s, con el azar inyectado", () => {
    expect(new SendGuard({ azar: () => 0 }).retardoAntesDeEnviar()).toBe(1500);
    expect(new SendGuard({ azar: () => 0.999999 }).retardoAntesDeEnviar()).toBe(4000);
    expect(new SendGuard({ azar: () => 0.5 }).retardoAntesDeEnviar()).toBe(2750);
  });
});

describe("pausa de WhatsApp (breaker)", () => {
  it("un 429 o un 403 pausan los envíos durante la pausa configurada y luego se reanudan", () => {
    let t = 1_000_000;
    const g = new SendGuard({ ahora: () => t, pausaMs: 60_000 });
    expect(g.registrarRespuestaWhatsApp(429)).toBe(true);
    expect(g.estaPausado()).toBe(true);
    expect(g.motivoLimite()).toContain("pausó");
    t += 59_999;
    expect(g.estaPausado()).toBe(true);
    t += 1;
    expect(g.estaPausado()).toBe(false);
    expect(g.motivoLimite()).toBeNull();
    expect(g.registrarRespuestaWhatsApp(403)).toBe(true);
    expect(g.estaPausado()).toBe(true);
  });

  it("otros códigos (500, 408, sin código) no pausan", () => {
    const g = new SendGuard({ ahora: () => 0 });
    expect(g.registrarRespuestaWhatsApp(500)).toBe(false);
    expect(g.registrarRespuestaWhatsApp(408)).toBe(false);
    expect(g.registrarRespuestaWhatsApp(undefined)).toBe(false);
    expect(g.estaPausado()).toBe(false);
  });
});

describe("tope diario", () => {
  it("al llegar al tope bloquea hasta el cambio de día local, y el contador se reinicia", () => {
    let t = new Date(2026, 11, 25, 10, 0, 0).getTime();
    const g = new SendGuard({ ahora: () => t, topeDiario: 2 });
    g.registrarEnvio();
    expect(g.topeAlcanzado()).toBe(false);
    g.registrarEnvio();
    expect(g.topeAlcanzado()).toBe(true);
    expect(g.motivoLimite()).toContain("tope diario de 2");
    t = new Date(2026, 11, 26, 0, 0, 1).getTime();
    expect(g.topeAlcanzado()).toBe(false);
    expect(g.motivoLimite()).toBeNull();
  });
});

describe("clasificación de errores de envío", () => {
  it("429 es un límite (not_sent RATE_LIMITED, reintentable)", () => {
    expect(clasificarErrorDeEnvio(boom(429))).toMatchObject({ status: "not_sent", code: CODIGO_LIMITE });
  });

  it("403 es destinatario no válido por código HTTP, no por texto", () => {
    expect(clasificarErrorDeEnvio(boom(403))).toMatchObject({ status: "not_sent", code: "INVALID_RECIPIENT" });
  });

  it("'not registered' sigue siendo destinatario no válido", () => {
    expect(clasificarErrorDeEnvio(new Error("the number is not registered on WhatsApp"))).toMatchObject({ code: "INVALID_RECIPIENT" });
  });

  it("un error genérico con la palabra 'invalid' ya NO es destinatario inválido: es desconocido (no se reenvía)", () => {
    expect(clasificarErrorDeEnvio(new Error("Invalid stanza received"))).toEqual({ status: "unknown", code: "SEND_ERROR" });
    expect(clasificarErrorDeEnvio(boom(500))).toEqual({ status: "unknown", code: "SEND_ERROR" });
  });

  it("codigoHttpDeError lee output.statusCode y devuelve undefined si no existe", () => {
    expect(codigoHttpDeError(boom(429))).toBe(429);
    expect(codigoHttpDeError(new Error("x"))).toBeUndefined();
  });
});

describe("tope diario desde el entorno", () => {
  it("usa GATEWAY_DAILY_SEND_CAP si es un entero positivo; si no, el valor por defecto", () => {
    expect(topeDiarioDesdeEntorno({ GATEWAY_DAILY_SEND_CAP: "120" })).toBe(120);
    expect(topeDiarioDesdeEntorno({ GATEWAY_DAILY_SEND_CAP: "-5" })).toBe(TOPE_DIARIO_POR_DEFECTO);
    expect(topeDiarioDesdeEntorno({})).toBe(TOPE_DIARIO_POR_DEFECTO);
  });
});
