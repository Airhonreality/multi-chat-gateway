/*
 * Fuente de verdad del QR de WhatsApp en Canales (solo servidor). El dueño del QR es el gateway Baileys: su
 * GET /api/gateway/qr devuelve el QR que tiene pendiente de escaneo en este momento. Si el gateway no responde
 * (caído o en otro equipo), el respaldo es el último evento gateway.qr persistido en la base, con su hora, y solo
 * vale si el gateway sigue vivo y el QR no ha caducado. El registro en memoria del proceso web no decide el QR.
 * La ruta del QR exige el token del gateway (qr-token.ts) como Bearer; sin token no se pregunta.
 */

import { interpretarPuertoGateway } from "./gateway-puerto";

/** Dirección del gateway local (puerto por defecto del gateway). Se cambia con MCG_GATEWAY_URL o MCG_GATEWAY_PORT. */
export const GATEWAY_LOCAL_DEFECTO = "http://127.0.0.1:8080";

const TIMEOUT_CONSULTA_MS = 1500;

export interface QrPendiente {
  qr: string;
  occurredAt: Date;
}

/** Lo que dice el gateway en vivo: no alcanzable, o alcanzable con su QR pendiente (null si no hay). */
export type RespuestaGatewayQr = { alcanzable: false } | { alcanzable: true; qr: string | null };

/**
 * URL base del gateway: MCG_GATEWAY_URL si está definida; si no, el gateway local en MCG_GATEWAY_PORT (o 8080). Sin
 * barra final. Aquí un puerto no válido cae al por defecto: es solo una lectura, y el arranque (gateway-arranque.ts)
 * sí se niega con ese mismo valor.
 */
export function urlDelGateway(env: Readonly<Record<string, string | undefined>>): string {
  const valor = env.MCG_GATEWAY_URL?.trim() ?? "";
  if (valor.length > 0) return valor.replace(/\/+$/, "");
  const puerto = interpretarPuertoGateway(env.MCG_GATEWAY_PORT);
  return puerto.ok ? `http://127.0.0.1:${puerto.puerto}` : GATEWAY_LOCAL_DEFECTO;
}

/**
 * Pregunta al gateway por su QR pendiente, con el token del gateway como Bearer. Sin token no se pregunta: el gateway
 * respondería 401. Cualquier fallo (conexión rehusada, tiempo agotado, 401 o código distinto de 200, cuerpo que no es
 * `{ qr: texto }`) cuenta como no alcanzable: nunca lanza.
 */
export async function consultarQrDelGateway(
  baseUrl: string,
  opciones: { fetchImpl?: typeof fetch; timeoutMs?: number; token?: string | null } = {},
): Promise<RespuestaGatewayQr> {
  if (!opciones.token) return { alcanzable: false };
  const fetchImpl = opciones.fetchImpl ?? fetch;
  try {
    const respuesta = await fetchImpl(`${baseUrl.replace(/\/+$/, "")}/api/gateway/qr`, {
      cache: "no-store",
      headers: { authorization: `Bearer ${opciones.token}` },
      signal: AbortSignal.timeout(opciones.timeoutMs ?? TIMEOUT_CONSULTA_MS),
    });
    if (!respuesta.ok) return { alcanzable: false };
    const cuerpo: unknown = await respuesta.json();
    if (typeof cuerpo !== "object" || cuerpo === null || typeof (cuerpo as { qr?: unknown }).qr !== "string") {
      return { alcanzable: false };
    }
    const qr = (cuerpo as { qr: string }).qr;
    return { alcanzable: true, qr: qr.length > 0 ? qr : null };
  } catch {
    return { alcanzable: false };
  }
}

/**
 * Decide qué QR se muestra para escanear ahora.
 * - Gateway conectado (último latido online y reciente): nunca hay QR.
 * - Gateway alcanzable: manda su QR pendiente. Su hora es la del evento persistido si es el mismo texto; si no, ahora.
 * - Gateway no alcanzable: solo el último QR persistido, si el gateway sigue vivo y el QR tiene menos de `caducidadMs`.
 */
export function decidirQrVigente(input: {
  respuesta: RespuestaGatewayQr;
  conectado: boolean;
  vivo: boolean;
  ultimoQr: QrPendiente | null;
  ahora: Date;
  caducidadMs: number;
}): QrPendiente | null {
  if (input.conectado) return null;
  const { respuesta, ultimoQr } = input;
  if (respuesta.alcanzable) {
    if (respuesta.qr === null) return null;
    const occurredAt = ultimoQr !== null && ultimoQr.qr === respuesta.qr ? ultimoQr.occurredAt : input.ahora;
    return { qr: respuesta.qr, occurredAt };
  }
  if (!input.vivo || ultimoQr === null) return null;
  return input.ahora.getTime() - ultimoQr.occurredAt.getTime() <= input.caducidadMs ? ultimoQr : null;
}
