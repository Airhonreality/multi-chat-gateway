import { describe, expect, it } from "vitest";
import { cuentaComoDesconexion, RateGuard } from "../src/history/rate-guard";

describe("RateGuard", () => {
  it("dispara la pausa al llegar al número de desconexiones dentro de la ventana", () => {
    let now = 0;
    const guard = new RateGuard({ disconnectLimit: 3, windowMs: 60_000, now: () => now });
    expect(guard.recordDisconnect()).toBeNull();
    now = 10_000;
    expect(guard.recordDisconnect()).toBeNull();
    now = 20_000;
    expect(guard.recordDisconnect()).toMatch(/3 desconexiones/);
  });

  it("las desconexiones fuera de la ventana no cuentan", () => {
    let now = 0;
    const guard = new RateGuard({ disconnectLimit: 3, windowMs: 60_000, now: () => now });
    guard.recordDisconnect();
    now = 30_000;
    guard.recordDisconnect();
    now = 120_000; // las dos primeras ya caducaron
    expect(guard.recordDisconnect()).toBeNull();
    now = 130_000;
    expect(guard.recordDisconnect()).toBeNull();
  });

  it("tras disparar, el conteo se reinicia", () => {
    let now = 0;
    const guard = new RateGuard({ disconnectLimit: 2, windowMs: 60_000, now: () => now });
    guard.recordDisconnect();
    expect(guard.recordDisconnect()).not.toBeNull();
    // Tras disparar, la siguiente desconexión empieza un conteo nuevo.
    now = 1;
    expect(guard.recordDisconnect()).toBeNull();
    now = 2;
    expect(guard.recordDisconnect()).not.toBeNull();
  });

  it("429 y 403 de WhatsApp disparan motivo; otros códigos no", () => {
    const guard = new RateGuard({ disconnectLimit: 3, windowMs: 60_000, now: () => 0 });
    expect(guard.recordWhatsAppStatus(429)).toMatch(/429/);
    expect(guard.recordWhatsAppStatus(403)).toMatch(/403/);
    expect(guard.recordWhatsAppStatus(500)).toBeNull();
    expect(guard.recordWhatsAppStatus(undefined)).toBeNull();
  });
});

describe("cuentaComoDesconexion", () => {
  it("un 408 (QR caducado) o un 515 (reinicio tras emparejar) no cuentan", () => {
    expect(cuentaComoDesconexion({ statusCode: 408, parando: false })).toBe(false);
    expect(cuentaComoDesconexion({ statusCode: 515, parando: false })).toBe(false);
  });

  it("un cierre sin código durante el parado propio no cuenta", () => {
    expect(cuentaComoDesconexion({ statusCode: undefined, parando: true })).toBe(false);
    expect(cuentaComoDesconexion({ statusCode: 428, parando: true })).toBe(false);
  });

  it("una desconexión real fuera del parado sí cuenta", () => {
    expect(cuentaComoDesconexion({ statusCode: 428, parando: false })).toBe(true);
    expect(cuentaComoDesconexion({ statusCode: undefined, parando: false })).toBe(true);
  });
});
