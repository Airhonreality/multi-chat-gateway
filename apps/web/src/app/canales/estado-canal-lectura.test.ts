import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import type { ChannelRow, GatewayRow } from "@agency/db";
import { leerEstadoBaileys, type LecturaCanal } from "./estado-canal-lectura";
import type { QrPendiente, RespuestaGatewayQr } from "./qr-vivo";
import { QR_TOKEN_FILE } from "./qr-token";

/** Temporales bajo ~/.cache/mcg-work (nunca en /tmp). */
const BASE = path.join(os.homedir(), ".cache", "mcg-work");

/*
 * Lectura del estado de Canales con el gateway simulado. Cubre el caso que dejaba /canales sin QR: la web se
 * reinicia (no hay registro en memoria del proceso) y el gateway sigue esperando el escaneo.
 */

const AHORA = new Date("2026-12-18T10:00:00.000Z");
const ORG = "org-1";
const CANAL_ID = "canal-1";
const hace = (segundos: number): Date => new Date(AHORA.getTime() - segundos * 1000);

type Lectores = Parameters<typeof leerEstadoBaileys>[0];

const canal = { id: CANAL_ID, organizationId: ORG, provider: "baileys-gateway", displayName: "WhatsApp" } as unknown as ChannelRow;

function fila(status: string, latidoHaceSeg: number | null): GatewayRow {
  return {
    id: "gw-1",
    organizationId: ORG,
    channelId: CANAL_ID,
    status,
    lastHeartbeatAt: latidoHaceSeg === null ? null : hace(latidoHaceSeg),
  } as unknown as GatewayRow;
}

function lee(opciones: {
  fila: GatewayRow | null;
  qrBase?: QrPendiente | null;
  gateway: RespuestaGatewayQr;
  procesoVivo?: boolean;
}): Promise<LecturaCanal> {
  const gateways = {
    findByChannel: async () => opciones.fila,
    latestQr: async () => opciones.qrBase ?? null,
  } as unknown as Lectores["gateways"];
  const instance = { channelHealthEvents: async () => [] } as unknown as Lectores["instance"];
  return leerEstadoBaileys({
    instance,
    gateways,
    organizationId: ORG,
    channels: [canal],
    now: AHORA,
    repoDir: null,
    gatewayUrl: "http://gateway.test",
    deps: {
      consultarGateway: async () => opciones.gateway,
      procesoVivo: async () => opciones.procesoVivo ?? false,
    },
  });
}

describe("leerEstadoBaileys: reinicio de la web con el gateway esperando escaneo", () => {
  it("(a) registro en memoria vacío y gateway con QR pendiente: esperando escaneo y se muestra el QR", async () => {
    const lectura = await lee({
      fila: fila("degraded", 20),
      qrBase: { qr: "2@qr-en-vivo", occurredAt: hace(40) },
      gateway: { alcanzable: true, qr: "2@qr-en-vivo" },
      procesoVivo: false,
    });
    expect(lectura.decision.estado).toBe("escanear_qr");
    expect(lectura.decision.motivo).toBe("qr_listo");
    expect(lectura.qr?.qr).toBe("2@qr-en-vivo");
  });

  it("(a) el QR en vivo se muestra aunque la base no tenga ningún evento gateway.qr", async () => {
    const lectura = await lee({
      fila: fila("degraded", 20),
      qrBase: null,
      gateway: { alcanzable: true, qr: "2@solo-en-vivo" },
    });
    expect(lectura.decision.estado).toBe("escanear_qr");
    expect(lectura.qr?.qr).toBe("2@solo-en-vivo");
  });

  it("(d) gateway no alcanzable desde la web pero con latido reciente: usa el último QR persistido si es vigente", async () => {
    const lectura = await lee({
      fila: fila("degraded", 20),
      qrBase: { qr: "2@fresco-en-base", occurredAt: hace(30) },
      gateway: { alcanzable: false },
    });
    expect(lectura.decision.estado).toBe("escanear_qr");
    expect(lectura.qr?.qr).toBe("2@fresco-en-base");
  });
});

describe("leerEstadoBaileys: gateway no alcanzable", () => {
  it("(b) QR persistido fuera de vigencia: no se muestra y el estado es sin conexión con el gateway", async () => {
    const lectura = await lee({
      fila: fila("offline", 600),
      qrBase: { qr: "2@viejo", occurredAt: hace(180) },
      gateway: { alcanzable: false },
      procesoVivo: false,
    });
    expect(lectura.qr).toBeNull();
    expect(lectura.decision.estado).toBe("sin_gateway");
    expect(lectura.decision.motivo).toBe("sin_conexion_gateway");
  });

  it("(e) QR persistido reciente pero gateway muerto (sin proceso ni latido): no se muestra un QR inútil", async () => {
    const lectura = await lee({
      fila: fila("degraded", 600),
      qrBase: { qr: "2@fresco-pero-muerto", occurredAt: hace(30) },
      gateway: { alcanzable: false },
      procesoVivo: false,
    });
    expect(lectura.qr).toBeNull();
    expect(lectura.decision.motivo).toBe("sin_conexion_gateway");
  });
});

describe("leerEstadoBaileys: gateway conectado", () => {
  it("(c) online con latido reciente: conectado y sin QR, aunque el gateway respondiera uno", async () => {
    const lectura = await lee({
      fila: fila("online", 10),
      qrBase: { qr: "2@residuo", occurredAt: hace(60) },
      gateway: { alcanzable: true, qr: "2@residuo" },
      procesoVivo: true,
    });
    expect(lectura.decision.estado).toBe("conectado");
    expect(lectura.qr).toBeNull();
  });

  it("(c) gateway alcanzable sin QR pendiente y online: conectado sin QR", async () => {
    const lectura = await lee({ fila: fila("online", 10), gateway: { alcanzable: true, qr: null }, procesoVivo: true });
    expect(lectura.decision.estado).toBe("conectado");
    expect(lectura.qr).toBeNull();
  });
});

describe("leerEstadoBaileys: token del QR", () => {
  /** Lee el canal con un repo temporal y devuelve el token que recibió el gateway. */
  async function tokenRecibido(repoDir: string | null, fichero: { contenido: string; modo: number } | null): Promise<string | null> {
    const recibidos: Array<string | null> = [];
    const gateways = {
      findByChannel: async () => fila("degraded", 20),
      latestQr: async () => null,
    } as unknown as Lectores["gateways"];
    const instance = { channelHealthEvents: async () => [] } as unknown as Lectores["instance"];
    const previo = process.env.MCG_GATEWAY_DATA_DIR;
    delete process.env.MCG_GATEWAY_DATA_DIR;
    try {
      if (repoDir !== null && fichero !== null) {
        const datos = path.join(repoDir, "apps", "gateway-baileys", "data");
        fs.mkdirSync(datos, { recursive: true });
        fs.writeFileSync(path.join(datos, QR_TOKEN_FILE), fichero.contenido, { mode: fichero.modo });
        fs.chmodSync(path.join(datos, QR_TOKEN_FILE), fichero.modo);
      }
      await leerEstadoBaileys({
        instance,
        gateways,
        organizationId: ORG,
        channels: [canal],
        now: AHORA,
        repoDir,
        gatewayUrl: "http://gateway.test",
        deps: {
          consultarGateway: async (_baseUrl, token) => {
            recibidos.push(token);
            return { alcanzable: false };
          },
          procesoVivo: async () => false,
        },
      });
    } finally {
      if (previo !== undefined) process.env.MCG_GATEWAY_DATA_DIR = previo;
    }
    expect(recibidos).toHaveLength(1);
    return recibidos[0];
  }

  it("lee el token del fichero qr-token de la carpeta de datos del repo y se lo pasa al gateway", async () => {
    fs.mkdirSync(BASE, { recursive: true });
    const repo = fs.mkdtempSync(path.join(BASE, "lectura-token-"));
    try {
      expect(await tokenRecibido(repo, { contenido: "token-de-lectura", modo: 0o600 })).toBe("token-de-lectura");
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  });

  it("sin fichero de token (o con permisos abiertos) no hay token: el gateway no se pregunta con cabecera", async () => {
    fs.mkdirSync(BASE, { recursive: true });
    const repo = fs.mkdtempSync(path.join(BASE, "lectura-token-"));
    try {
      expect(await tokenRecibido(repo, null)).toBeNull();
      expect(await tokenRecibido(repo, { contenido: "token-abierto", modo: 0o644 })).toBeNull();
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  });
});
