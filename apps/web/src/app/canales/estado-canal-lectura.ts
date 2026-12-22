import type { ChannelRow, GatewayRow, GatewayRepository, InstanceRepository } from "@agency/db";
import { dataDirDeGateway } from "./gateway-arranque";
import { gatewayVivoAhora, hayConfiguracionGuardada } from "./gateway-proceso";
import { estadoDelCanal, type EntradasEstadoCanal, type EstadoDelCanal } from "./estado-canal";
import { consultarQrDelGateway, decidirQrVigente, urlDelGateway, type QrPendiente, type RespuestaGatewayQr } from "./qr-vivo";
import { leerTokenQr } from "./qr-token";
import { GATEWAY_FRESH_MS, gatewayIsOnline } from "./sync-policy";

/*
 * Lectura de las entradas de `estadoDelCanal` (solo servidor). Es el único camino que lee el gateway, el
 * latido, el QR, el proceso y la sesión guardada: Canales, /sources y la sincronización la usan igual.
 * QR: el gateway en vivo manda (qr-vivo.ts); si no responde, el último gateway.qr persistido con su hora.
 */

/** Un QR caduca a los 2 minutos (el gateway lo renueva mientras espera). */
export const QR_EXPIRY_MS = 120_000;

export interface LecturaCanal {
  canal: ChannelRow | null;
  gateway: GatewayRow | null;
  /** QR vigente para escanear ahora, o null. */
  qr: QrPendiente | null;
  entradas: EntradasEstadoCanal;
  decision: EstadoDelCanal;
}

/** Puntos de E/S de la lectura. Por defecto son los reales; las pruebas los sustituyen. */
export interface DependenciasLectura {
  /** Pregunta al gateway por su QR. El token es el de qr-token (null = no se pregunta). */
  consultarGateway: (baseUrl: string, token: string | null) => Promise<RespuestaGatewayQr>;
  /** Proceso del gateway en marcha (en memoria o PID de una ejecución anterior). */
  procesoVivo: () => Promise<boolean>;
}

const DEPENDENCIAS_REALES: DependenciasLectura = {
  consultarGateway: (baseUrl, token) => consultarQrDelGateway(baseUrl, { token }),
  procesoVivo: () => gatewayVivoAhora(),
};

export async function leerEstadoBaileys(input: {
  instance: Pick<InstanceRepository, "channelHealthEvents">;
  /** Null si el contenedor no es live: sin gateway no hay latido que leer. */
  gateways: Pick<GatewayRepository, "findByChannel" | "latestQr"> | null;
  organizationId: string;
  channels: ReadonlyArray<ChannelRow>;
  now: Date;
  /** Carpeta del repositorio (MCG_REPO_DIR), o null si la app no puede arrancar el gateway. */
  repoDir: string | null;
  /** Dirección del gateway local. Por defecto, MCG_GATEWAY_URL, o http://127.0.0.1 con MCG_GATEWAY_PORT (u 8080). */
  gatewayUrl?: string;
  deps?: Partial<DependenciasLectura>;
}): Promise<LecturaCanal> {
  const { instance, gateways, organizationId, now } = input;
  const dependencias: DependenciasLectura = { ...DEPENDENCIAS_REALES, ...input.deps };
  const canal = input.channels.find((c) => c.provider === "baileys-gateway") ?? null;
  const gateway = canal && gateways ? await gateways.findByChannel(organizationId, canal.id) : null;

  const ahoraMs = now.getTime();
  const latidoMs = gateway?.lastHeartbeatAt ? gateway.lastHeartbeatAt.getTime() : null;
  const latidoReciente = latidoMs !== null && ahoraMs - latidoMs <= GATEWAY_FRESH_MS;
  // Conectado: último latido "online" y reciente. Con el gateway conectado nunca se muestra QR.
  const conectado = gateway ? gatewayIsOnline(gateway, now) : false;

  const ultimoQr = canal && gateways ? await gateways.latestQr(organizationId, canal.id) : null;
  // Token de la ruta del QR: el fichero qr-token de la carpeta de datos del gateway (MCG_GATEWAY_DATA_DIR o la del repo).
  const dataDirGateway = process.env.MCG_GATEWAY_DATA_DIR?.trim() || (input.repoDir !== null ? dataDirDeGateway(input.repoDir) : null);
  const tokenQr = canal && gateways && dataDirGateway !== null ? await leerTokenQr(dataDirGateway) : null;
  const respuesta: RespuestaGatewayQr =
    canal && gateways
      ? await dependencias.consultarGateway(input.gatewayUrl ?? urlDelGateway(process.env), tokenQr)
      : { alcanzable: false };
  const procesoVivo = await dependencias.procesoVivo();
  const vivo = respuesta.alcanzable || procesoVivo || latidoReciente;
  const qr = decidirQrVigente({ respuesta, conectado, vivo, ultimoQr, ahora: now, caducidadMs: QR_EXPIRY_MS });

  const eventos = canal ? await instance.channelHealthEvents(organizationId, canal.id, 10) : [];
  const ultimoEvento = eventos.find((e) => e.kind !== "gateway.qr" && e.kind !== "gateway.heartbeat")?.kind ?? null;

  const sesionRestaurable =
    input.repoDir !== null && (await hayConfiguracionGuardada(dataDirDeGateway(input.repoDir, process.env.MCG_GATEWAY_DATA_DIR?.trim() || undefined)));

  const entradas: EntradasEstadoCanal = {
    hayCanal: canal !== null,
    estadoGateway: gateway?.status ?? null,
    latidoMs,
    ahoraMs,
    gatewayVivo: procesoVivo || respuesta.alcanzable,
    qrVigente: qr !== null,
    sesionRestaurable,
    ultimoEvento,
    gatewayAlcanzable: respuesta.alcanzable,
    gatewayConocido: latidoMs !== null || ultimoQr !== null,
  };
  return { canal, gateway, qr, entradas, decision: estadoDelCanal(entradas) };
}
