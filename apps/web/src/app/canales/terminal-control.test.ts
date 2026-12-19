import { describe, expect, it } from "vitest";
import {
  formatearEstado,
  gatewayConectado,
  LATIDO_FRESCO_MS,
  lineaRegistroTerminal,
  ORIGEN_TERMINAL,
  parsearSubcomando,
  ultimoLatido,
} from "./terminal-control";

describe("parsearSubcomando", () => {
  it("acepta reiniciar, detener y estado", () => {
    expect(parsearSubcomando(["reiniciar"])).toEqual({ ok: true, subcomando: "reiniciar" });
    expect(parsearSubcomando(["detener"])).toEqual({ ok: true, subcomando: "detener" });
    expect(parsearSubcomando(["estado"])).toEqual({ ok: true, subcomando: "estado" });
  });

  it("rechaza subcomandos desconocidos, incluidas mayúsculas y variantes", () => {
    for (const malo of ["parar", "arrancar", "REINICIAR", "estado ", "--stop", ""]) {
      const r = parsearSubcomando([malo]);
      expect(r.ok).toBe(false);
    }
  });

  it("rechaza rutas, servidores remotos y argumentos extra", () => {
    expect(parsearSubcomando(["/tmp/otra-carpeta"]).ok).toBe(false);
    expect(parsearSubcomando(["https://example.com"]).ok).toBe(false);
    expect(parsearSubcomando(["estado", "extra"]).ok).toBe(false);
    expect(parsearSubcomando(["reiniciar", "--force"]).ok).toBe(false);
  });

  it("rechaza no recibir ningún subcomando", () => {
    const r = parsearSubcomando([]);
    expect(r.ok).toBe(false);
  });
});

describe("lineaRegistroTerminal", () => {
  it("empieza por [gateway] y lleva origen terminal y el usuario del sistema", () => {
    const linea = lineaRegistroTerminal({
      fecha: "2026-12-15T10:00:00.000Z",
      usuario: "airhon",
      accion: "detener",
      detalle: "pid 123; señal SIGTERM",
    });
    expect(linea.startsWith("[gateway] ")).toBe(true);
    expect(linea).toContain(`origen ${ORIGEN_TERMINAL};`);
    expect(linea).toContain("usuario airhon;");
    expect(linea).toContain("accion detener;");
    expect(ORIGEN_TERMINAL).toBe("terminal");
  });

  it("usa 'desconocido' si el usuario llega vacío", () => {
    const linea = lineaRegistroTerminal({ fecha: "x", usuario: "  ", accion: "estado", detalle: "d" });
    expect(linea).toContain("usuario desconocido;");
  });
});

describe("ultimoLatido", () => {
  const linea = (connected: boolean, time: number) =>
    `[gateway] {"level":30,"time":${time},"pid":1,"connected":${connected},"qrPending":false,"msg":"gateway.heartbeat_state"}`;

  it("devuelve el último latido del texto", () => {
    const texto = [linea(false, 1000), "[gateway] otra cosa", linea(true, 2000)].join("\n");
    expect(ultimoLatido(texto)).toEqual({ connected: true, tiempoMs: 2000 });
  });

  it("ignora líneas cortadas o sin los campos esperados", () => {
    const texto = [linea(true, 1000), '[gateway] {"msg":"gateway.heartbeat_state","connected":"si"', '[gateway] {"msg":"gateway.heartbeat_state","connected":true}'].join("\n");
    expect(ultimoLatido(texto)).toEqual({ connected: true, tiempoMs: 1000 });
  });

  it("devuelve null si no hay latidos", () => {
    expect(ultimoLatido("[gateway] Parada: pid 1\n")).toBeNull();
    expect(ultimoLatido("")).toBeNull();
  });
});

describe("gatewayConectado y formatearEstado", () => {
  const ahora = Date.parse("2026-12-15T12:00:00.000Z");

  it("solo cuenta conectado con latido reciente y connected true", () => {
    expect(gatewayConectado({ connected: true, tiempoMs: ahora - 1000 }, ahora)).toBe(true);
    expect(gatewayConectado({ connected: false, tiempoMs: ahora - 1000 }, ahora)).toBe(false);
    expect(gatewayConectado({ connected: true, tiempoMs: ahora - LATIDO_FRESCO_MS - 1 }, ahora)).toBe(false);
    expect(gatewayConectado(null, ahora)).toBe(false);
  });

  it("muestra pid, conexión, latido y marca", () => {
    const lineas = formatearEstado({ pid: 4321, latido: { connected: true, tiempoMs: ahora }, paradaManual: true, ahoraMs: ahora });
    expect(lineas[0]).toBe("Gateway de WhatsApp: en marcha, pid 4321");
    expect(lineas[1]).toBe("Conectado a WhatsApp: sí");
    expect(lineas[2]).toContain("2026-12-15T12:00:00.000Z");
    expect(lineas[3]).toContain("sí");
  });

  it("dice claramente cuando no hay gateway ni latidos", () => {
    const lineas = formatearEstado({ pid: null, latido: null, paradaManual: false, ahoraMs: ahora });
    expect(lineas[0]).toBe("Gateway de WhatsApp: no está en marcha");
    expect(lineas[1]).toBe("Conectado a WhatsApp: no");
    expect(lineas[2]).toContain("sin registros");
    expect(lineas[3]).toBe("Parada manual marcada: no");
  });
});
