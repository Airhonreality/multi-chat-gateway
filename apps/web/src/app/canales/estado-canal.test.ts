import { describe, expect, it } from "vitest";
import { strings } from "@/lib/strings";
import {
  EVENTO_BLOQUEO,
  estadoDelCanal,
  etiquetaDelEstado,
  textoDelEstado,
  type AccionCanal,
  type EntradasEstadoCanal,
  type EstadoCanal,
} from "./estado-canal";
import { GATEWAY_FRESH_MS } from "./sync-policy";

const AHORA = Date.parse("2026-12-05T12:00:00.000Z");
const FRESCO = AHORA - 30_000;
const CADUCADO = AHORA - GATEWAY_FRESH_MS - 1_000;

function entradas(parcial: Partial<EntradasEstadoCanal> = {}): EntradasEstadoCanal {
  return {
    hayCanal: true,
    estadoGateway: null,
    latidoMs: null,
    ahoraMs: AHORA,
    gatewayVivo: false,
    qrVigente: false,
    sesionRestaurable: false,
    ultimoEvento: null,
    ...parcial,
  };
}

describe("estadoDelCanal: casos principales", () => {
  it("sin canal: sin gateway, con Conectar para crear el canal", () => {
    expect(estadoDelCanal(entradas({ hayCanal: false }))).toEqual({
      estado: "sin_gateway",
      accion: "conectar",
      paso: "connect",
      motivo: "sin_canal",
    });
  });

  it("online con latido reciente es conectado, sin acción pendiente", () => {
    expect(estadoDelCanal(entradas({ estadoGateway: "online", latidoMs: FRESCO, gatewayVivo: true }))).toEqual({
      estado: "conectado",
      accion: "ninguna",
      paso: "done",
      motivo: "en_linea",
    });
  });

  it("online pero con latido caducado no es conectado (el proceso pudo morir)", () => {
    const decision = estadoDelCanal(entradas({ estadoGateway: "online", latidoMs: CADUCADO }));
    expect(decision.estado).toBe("sin_gateway");
  });

  it("online sin ningún latido no es conectado", () => {
    expect(estadoDelCanal(entradas({ estadoGateway: "online", latidoMs: null, gatewayVivo: true })).estado).toBe("reconectando");
  });

  it("gateway vivo y QR vigente: escanear QR, con Actualizar QR", () => {
    expect(estadoDelCanal(entradas({ estadoGateway: "degraded", latidoMs: FRESCO, qrVigente: true }))).toEqual({
      estado: "escanear_qr",
      accion: "actualizar_qr",
      paso: "scan",
      motivo: "qr_listo",
    });
  });

  it("gateway vivo sin QR: reconectando, con Volver a arrancar", () => {
    expect(estadoDelCanal(entradas({ estadoGateway: "never_connected", gatewayVivo: true }))).toEqual({
      estado: "reconectando",
      accion: "volver_a_arrancar",
      paso: "scan",
      motivo: "esperando_qr",
    });
  });

  it("latido reciente aunque el proceso no esté en memoria cuenta como vivo", () => {
    expect(estadoDelCanal(entradas({ estadoGateway: "degraded", latidoMs: FRESCO })).estado).toBe("reconectando");
  });

  it("sin proceso ni latido: sin gateway, con sesión guardada se ofrece Conectar sin QR", () => {
    expect(estadoDelCanal(entradas({ estadoGateway: "offline", latidoMs: CADUCADO, sesionRestaurable: true }))).toEqual({
      estado: "sin_gateway",
      accion: "conectar",
      paso: "connect",
      motivo: "sesion_guardada",
    });
  });

  it("sin proceso ni latido y sin sesión guardada: sin gateway, Conectar y escanear", () => {
    expect(estadoDelCanal(entradas({ estadoGateway: "never_connected" })).motivo).toBe("sin_sesion");
  });

  it("bloqueo sospechado sin conexión: error, con revisión del teléfono", () => {
    expect(estadoDelCanal(entradas({ estadoGateway: "degraded", latidoMs: FRESCO, gatewayVivo: true, ultimoEvento: EVENTO_BLOQUEO }))).toEqual({
      estado: "error",
      accion: "volver_a_arrancar",
      paso: "scan",
      motivo: "bloqueo_sospechado",
    });
  });

  it("bloqueo sospechado no tapa un gateway conectado (el último estado manda)", () => {
    expect(estadoDelCanal(entradas({ estadoGateway: "online", latidoMs: FRESCO, ultimoEvento: EVENTO_BLOQUEO })).estado).toBe("conectado");
  });

  it("un QR vigente sin gateway vivo no muestra escanear: el QR es de una sesión muerta", () => {
    expect(estadoDelCanal(entradas({ estadoGateway: "offline", qrVigente: true })).estado).toBe("sin_gateway");
  });
});

/** Todas las combinaciones relevantes de entradas: canal, estado, latido, proceso, QR, sesión y evento. */
function todasLasEntradas(): EntradasEstadoCanal[] {
  const out: EntradasEstadoCanal[] = [];
  for (const hayCanal of [false, true])
    for (const estadoGateway of [null, "never_connected", "online", "degraded", "offline"])
      for (const latidoMs of [null, FRESCO, CADUCADO])
        for (const gatewayVivo of [false, true])
          for (const qrVigente of [false, true])
            for (const sesionRestaurable of [false, true])
              for (const ultimoEvento of [null, "gateway.connected", EVENTO_BLOQUEO])
                out.push({ hayCanal, estadoGateway, latidoMs, ahoraMs: AHORA, gatewayVivo, qrVigente, sesionRestaurable, ultimoEvento });
  return out;
}

const ACCION_ESPERADA: Record<EstadoCanal, AccionCanal> = {
  conectado: "ninguna",
  escanear_qr: "actualizar_qr",
  reconectando: "volver_a_arrancar",
  sin_gateway: "conectar",
  error: "volver_a_arrancar",
};

describe("estadoDelCanal: todas las combinaciones", () => {
  const casos = todasLasEntradas();

  it("cubre el barrido completo (720 combinaciones)", () => {
    expect(casos).toHaveLength(720);
  });

  it("cada combinación da un estado con una única acción y un único paso coherentes", () => {
    for (const caso of casos) {
      const decision = estadoDelCanal(caso);
      expect(decision.accion, JSON.stringify(caso)).toBe(ACCION_ESPERADA[decision.estado]);
      expect(decision.paso, JSON.stringify(caso)).toBe(decision.estado === "conectado" ? "done" : decision.estado === "sin_gateway" ? "connect" : "scan");
    }
  });

  it("conectado solo con canal, online y latido reciente", () => {
    for (const caso of casos) {
      const esperado = caso.hayCanal && caso.estadoGateway === "online" && caso.latidoMs === FRESCO;
      expect(estadoDelCanal(caso).estado === "conectado", JSON.stringify(caso)).toBe(esperado);
    }
  });

  it("nunca dice conectado ni escanear QR sin canal", () => {
    for (const caso of casos.filter((c) => !c.hayCanal)) {
      expect(estadoDelCanal(caso).estado).toBe("sin_gateway");
    }
  });

  it("escanear QR exige gateway vivo o latido reciente, y nunca estar conectado", () => {
    for (const caso of casos) {
      const decision = estadoDelCanal(caso);
      if (decision.estado !== "escanear_qr") continue;
      expect(caso.gatewayVivo || caso.latidoMs === FRESCO, JSON.stringify(caso)).toBe(true);
      expect(caso.qrVigente, JSON.stringify(caso)).toBe(true);
    }
  });

  it("cada combinación tiene una etiqueta y un texto en ambos modos (con y sin lanzador)", () => {
    for (const caso of casos) {
      const decision = estadoDelCanal(caso);
      expect(etiquetaDelEstado(decision.estado)).not.toBe("");
      expect(textoDelEstado(decision, true)).not.toBe("");
      expect(textoDelEstado(decision, false)).not.toBe("");
    }
  });
});

describe("textos del estado", () => {
  it("sin lanzador no se ofrece el botón de volver a arrancar", () => {
    const sinGateway = estadoDelCanal(entradas({ hayCanal: false }));
    expect(textoDelEstado(sinGateway, false)).toBe(strings.canales.baileys.estado.textoSinLanzador.sinGateway);
    expect(textoDelEstado(sinGateway, true)).toBe(strings.canales.baileys.estado.texto.sin_canal);
  });

  it("usa la misma etiqueta que la insignia de la cabecera y de la tarjeta", () => {
    expect(etiquetaDelEstado("conectado")).toBe(strings.canales.baileys.estado.label.conectado);
    expect(etiquetaDelEstado("sin_gateway")).toBe("Sin conectar");
  });

  it("gateway sin conexión con el gateway: sin_gateway con su motivo y un texto que lo dice (con y sin lanzador)", () => {
    const decision = estadoDelCanal(
      entradas({ estadoGateway: "offline", latidoMs: CADUCADO, gatewayAlcanzable: false, gatewayConocido: true }),
    );
    expect(decision).toEqual({ estado: "sin_gateway", accion: "conectar", paso: "connect", motivo: "sin_conexion_gateway" });
    expect(textoDelEstado(decision, true)).toMatch(/sin conexión con el gateway/i);
    expect(textoDelEstado(decision, false)).toMatch(/sin conexión con el gateway/i);
  });

  it("sin sondeo del gateway no cambia el motivo de sesión guardada", () => {
    expect(estadoDelCanal(entradas({ latidoMs: CADUCADO, sesionRestaurable: true, gatewayConocido: true })).motivo).toBe("sesion_guardada");
  });

  it("gateway alcanzable sin QR pendiente: reconectando, esperando el QR", () => {
    expect(estadoDelCanal(entradas({ gatewayAlcanzable: true, gatewayVivo: true, estadoGateway: "degraded" }))).toEqual({
      estado: "reconectando",
      accion: "volver_a_arrancar",
      paso: "scan",
      motivo: "esperando_qr",
    });
  });
});
