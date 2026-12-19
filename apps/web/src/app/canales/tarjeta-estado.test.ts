import { describe, expect, it } from "vitest";
import { strings } from "@/lib/strings";
import { estadoDelCanal, type EntradasEstadoCanal } from "./estado-canal";
import { FORMA_CODIGO, tipoActividad, tiempoDesde, vistaDeTarjeta, vistaMuestraSincronizacion, vistaPermiteVolverAConectar, type DispositivoPendiente } from "./tarjeta-estado";

const AHORA = Date.parse("2026-12-17T10:00:00Z");
const base: EntradasEstadoCanal = {
  hayCanal: true,
  estadoGateway: null,
  latidoMs: null,
  ahoraMs: AHORA,
  gatewayVivo: false,
  qrVigente: false,
  sesionRestaurable: false,
  ultimoEvento: null,
};
const pendiente: DispositivoPendiente = {
  code: "ABCD-1234",
  solicitadoAt: "2026-12-17T09:59:00Z",
  expiraAt: "2026-12-17T10:09:00Z",
};
const conectado = { ...base, estadoGateway: "online", latidoMs: AHORA - 1000 };

describe("vistaDeTarjeta (estados de la tarjeta de WhatsApp)", () => {
  it("A: sin canal o sin gateway vivo es 'sin conectar'", () => {
    expect(vistaDeTarjeta(estadoDelCanal({ ...base, hayCanal: false }), [])).toBe("sin_conectar");
    expect(vistaDeTarjeta(estadoDelCanal(base), [])).toBe("sin_conectar");
    expect(vistaDeTarjeta(estadoDelCanal({ ...base, sesionRestaurable: true }), [])).toBe("sin_conectar");
  });

  it("B: con equipos pendientes se muestra 'aprobación', aunque el gateway no esté vivo", () => {
    expect(vistaDeTarjeta(estadoDelCanal(base), [pendiente])).toBe("aprobacion");
    expect(vistaDeTarjeta(estadoDelCanal({ ...base, gatewayVivo: true }), [pendiente])).toBe("aprobacion");
  });

  it("B: gateway vivo sin QR y sin equipos es 'aprobación' (texto de instalación)", () => {
    const decision = estadoDelCanal({ ...base, gatewayVivo: true, estadoGateway: "starting" });
    expect(decision.motivo).toBe("esperando_qr");
    expect(vistaDeTarjeta(decision, [])).toBe("aprobacion");
  });

  it("escanear: con QR vigente, la vista es escanear aunque haya un equipo pendiente antes del QR", () => {
    const decision = estadoDelCanal({ ...base, gatewayVivo: true, qrVigente: true });
    expect(vistaDeTarjeta(decision, [])).toBe("escanear");
  });

  it("C: latido reciente y gateway en línea es 'conectado', aunque haya pendientes", () => {
    expect(vistaDeTarjeta(estadoDelCanal(conectado), [])).toBe("conectado");
    expect(vistaDeTarjeta(estadoDelCanal(conectado), [pendiente])).toBe("conectado");
  });

  it("D: bloqueo sospechado es 'atención'", () => {
    const decision = estadoDelCanal({ ...base, gatewayVivo: true, ultimoEvento: "gateway.suspected_block" });
    expect(vistaDeTarjeta(decision, [])).toBe("atencion");
  });

  it("reconectando siempre es 'aprobación' (la lectura solo produce reconectando al esperar QR)", () => {
    const decision = estadoDelCanal({ ...base, gatewayVivo: true, latidoMs: AHORA - 1000, estadoGateway: "starting" });
    expect(decision.estado).toBe("reconectando");
    expect(vistaDeTarjeta(decision, [])).toBe("aprobacion");
  });

  it("vistas que permiten 'Volver a conectar' y vistas que muestran sincronización", () => {
    expect(vistaPermiteVolverAConectar("atencion")).toBe(true);
    expect(vistaPermiteVolverAConectar("aprobacion")).toBe(true);
    expect(vistaPermiteVolverAConectar("escanear")).toBe(false);
    expect(vistaPermiteVolverAConectar("sin_conectar")).toBe(false);
    expect(vistaPermiteVolverAConectar("conectado")).toBe(false);
    expect(vistaMuestraSincronizacion("conectado")).toBe(true);
    expect(vistaMuestraSincronizacion("aprobacion")).toBe(false);
  });
});

describe("tiempoDesde (Sincronizado hace X)", () => {
  const textos = strings.canales.sync.age;
  it("sin registro devuelve null", () => {
    expect(tiempoDesde(null, textos)).toBeNull();
  });
  it("usa 'un momento', minutos, horas y días", () => {
    expect(tiempoDesde(0, textos)).toBe("un momento");
    expect(tiempoDesde(3, textos)).toBe("3 min");
    expect(tiempoDesde(125, textos)).toBe("2 h");
    expect(tiempoDesde(60 * 49, textos)).toBe("2 d");
  });
});

describe("tipoActividad (actividad sin jerga)", () => {
  it("traduce los eventos que importan y descarta los latidos", () => {
    expect(tipoActividad("gateway.qr")).toBe("qr");
    expect(tipoActividad("gateway.paired")).toBe("conectado");
    expect(tipoActividad("gateway.suspected_block")).toBe("aviso");
    expect(tipoActividad("gateway.fatal")).toBe("otro");
    expect(tipoActividad("gateway.heartbeat")).toBeNull();
    expect(tipoActividad("gateway.heartbeat_state")).toBeNull();
  });
});

describe("FORMA_CODIGO (código de aprobación ABCD-EFGH)", () => {
  it("acepta la forma completa y rechaza referencias y cadenas incompletas", () => {
    expect(FORMA_CODIGO.test("ABCD-EFGH")).toBe(true);
    expect(FORMA_CODIGO.test("abcd-1234")).toBe(true);
    expect(FORMA_CODIGO.test("REF-1234")).toBe(false);
    expect(FORMA_CODIGO.test("ABCD-EFG")).toBe(false);
    expect(FORMA_CODIGO.test("ABCDEFGH")).toBe(false);
  });
});
