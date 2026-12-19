import { randomBytes } from "node:crypto";
import { logger } from "./logger";
import { readStoredConfig, StoredConfigUnreadableError, writeStoredConfig, type StoredGatewayConfig } from "./pairing";

/*
 * Alta por código de dispositivo (ADR-017). El gateway no pide ni copia ningún secreto:
 *   1. Pide a la app un código corto (POST <appUrl>/api/gateway/device-codes) y lo imprime en su salida.
 *   2. Sondea (POST <appUrl>/api/gateway/device-codes/poll) hasta que el operador lo apruebe en /canales.
 *   3. Al aprobarse, la app entrega la credencial una sola vez; se guarda cifrada en <dataDir>/gateway.json (0600).
 *
 * El código en claro solo sale por la salida del proceso (para que el operador lo lea). No pasa por el logger
 * ni se guarda: los registros solo dicen en qué fase va el alta.
 */

export const DEVICE_POLL_INTERVAL_MS = 3_000;
const RETRY_AFTER_ERROR_MS = 10_000;
const RETRY_AFTER_FULL_MS = 30_000;

export interface DeviceCodeRequest {
  code: string;
  expiresAt: string;
}

export type DevicePollResult =
  | { status: "pending"; expiresAt: string }
  | { status: "approved"; gatewayId: string; organizationId: string; channelId: string; sharedSecret: string }
  | { status: "expired" | "used" | "not_found" | "retry" };

/** Error del servidor al pedir código. `retryAfterMs` indica cuánto esperar antes de reintentar. */
export class DeviceCodeError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "DeviceCodeError";
  }
}

export interface DevicePairingOptions {
  appUrl: string;
  dataDir: string;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  intervalMs?: number;
  /** Salida del código para el operador. Por defecto, stdout. Nunca pasa por el logger. */
  printCode?: (request: DeviceCodeRequest) => void;
}

const defaultSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function baseUrl(appUrl: string): string {
  return appUrl.replace(/\/$/, "");
}

/** Pide un código nuevo a la app. Lanza DeviceCodeError si el servidor responde con error. */
export async function requestDeviceCode(appUrl: string, fetchImpl: typeof fetch = fetch): Promise<DeviceCodeRequest> {
  const response = await fetchImpl(`${baseUrl(appUrl)}/api/gateway/device-codes`, { method: "POST" });
  const text = await response.text();
  if (!response.ok) throw new DeviceCodeError(`no se pudo pedir el código de alta (HTTP ${response.status})`, response.status);
  const body = JSON.parse(text) as { code?: unknown; expiresAt?: unknown };
  if (typeof body.code !== "string" || typeof body.expiresAt !== "string") {
    throw new DeviceCodeError("respuesta de código de alta no válida", response.status);
  }
  return { code: body.code, expiresAt: body.expiresAt };
}

/** Sondea el estado del código. Lanza si la red o el servidor fallan; el llamador reintenta. */
export async function pollDeviceCode(appUrl: string, code: string, fetchImpl: typeof fetch = fetch): Promise<DevicePollResult> {
  const response = await fetchImpl(`${baseUrl(appUrl)}/api/gateway/device-codes/poll`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code }),
  });
  const text = await response.text();
  if (response.status === 404) return { status: "not_found" };
  if (!response.ok) throw new DeviceCodeError(`sondeo del código de alta fallido (HTTP ${response.status})`, response.status);
  const body = JSON.parse(text) as Record<string, unknown>;
  switch (body.status) {
    case "pending":
      return { status: "pending", expiresAt: String(body.expiresAt ?? "") };
    case "approved":
      if (
        typeof body.gatewayId !== "string" ||
        typeof body.organizationId !== "string" ||
        typeof body.channelId !== "string" ||
        typeof body.sharedSecret !== "string"
      ) {
        throw new DeviceCodeError("credencial de alta no válida", response.status);
      }
      return {
        status: "approved",
        gatewayId: body.gatewayId,
        organizationId: body.organizationId,
        channelId: body.channelId,
        sharedSecret: body.sharedSecret,
      };
    case "expired":
      return { status: "expired" };
    case "used":
      return { status: "used" };
    case "retry":
      return { status: "retry" };
    default:
      throw new DeviceCodeError("estado de alta desconocido", response.status);
  }
}

function imprimirCodigo(request: DeviceCodeRequest): void {
  const hora = new Date(request.expiresAt).toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit" });
  process.stdout.write(
    [
      "",
      "  Alta del gateway de WhatsApp",
      `  Código: ${request.code}`,
      `  Introdúcelo en la web, en Canales, antes de las ${hora}.`,
      "",
      "",
    ].join("\n"),
  );
}

/**
 * Bucle de alta: pide código, lo muestra y sondea. Si caduca o se pierde, pide otro. Devuelve la configuración
 * guardada cuando el operador aprueba. Los errores de red y de servidor se reintentan; no se abandona.
 */
export async function runDevicePairing(options: DevicePairingOptions): Promise<StoredGatewayConfig> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const sleep = options.sleep ?? defaultSleep;
  const intervalMs = options.intervalMs ?? DEVICE_POLL_INTERVAL_MS;
  const printCode = options.printCode ?? imprimirCodigo;
  const conservarClave = conservableEncryptionKey(options.dataDir);

  for (;;) {
    let request: DeviceCodeRequest;
    try {
      request = await requestDeviceCode(options.appUrl, fetchImpl);
    } catch (error) {
      const espera = error instanceof DeviceCodeError && error.status === 429 ? RETRY_AFTER_FULL_MS : RETRY_AFTER_ERROR_MS;
      logger.warn({ error: String(error), esperaMs: espera }, "gateway.device_pairing.request_failed");
      await sleep(espera);
      continue;
    }
    printCode(request);
    logger.info({}, "gateway.device_pairing.waiting_approval");

    // Sondeo hasta un estado terminal para este código.
    for (;;) {
      await sleep(intervalMs);
      let estado: DevicePollResult;
      try {
        estado = await pollDeviceCode(options.appUrl, request.code, fetchImpl);
      } catch (error) {
        logger.warn({ error: String(error) }, "gateway.device_pairing.poll_failed");
        continue;
      }
      if (estado.status === "pending" || estado.status === "retry") continue;
      if (estado.status === "approved") {
        const stored: StoredGatewayConfig = {
          appUrl: baseUrl(options.appUrl),
          gatewayId: estado.gatewayId,
          organizationId: estado.organizationId,
          channelId: estado.channelId,
          sharedSecret: estado.sharedSecret,
          encryptionKey: conservarClave ?? randomBytes(32).toString("base64"),
        };
        writeStoredConfig(options.dataDir, stored);
        logger.info({ gatewayId: stored.gatewayId }, "gateway.device_pairing.approved");
        return stored;
      }
      // expired, used o not_found: se pide un código nuevo.
      logger.info({ estado: estado.status }, "gateway.device_pairing.restart");
      break;
    }
  }
}

/** Clave de cifrado de la sesión ya guardada, si la hay y es legible: se conserva para no perder la sesión. */
function conservableEncryptionKey(dataDir: string): string | undefined {
  try {
    return readStoredConfig(dataDir)?.encryptionKey;
  } catch (error) {
    if (error instanceof StoredConfigUnreadableError) return undefined;
    throw error;
  }
}

/**
 * Arranque por código de dispositivo: solo cuando no hay configuración (ni guardada ni por variables) ni código
 * legado. Con APP_URL basta; sin ella no hay a quién pedir el código y falla con un mensaje claro.
 */
export async function ensureDevicePaired(
  env: Record<string, string | undefined>,
  dataDir: string,
  options: Partial<Omit<DevicePairingOptions, "appUrl" | "dataDir">> = {},
): Promise<"device-paired" | "none"> {
  if (env.GATEWAY_PAIRING_CODE?.trim() || env.GATEWAY_ID) return "none";
  if (env.GATEWAY_DEVICE_PAIRING === "false") return "none";
  try {
    if (readStoredConfig(dataDir) !== null) return "none";
  } catch (error) {
    if (!(error instanceof StoredConfigUnreadableError)) throw error;
    // Ilegible (otro equipo o corrupto): se vuelve a emparejar y se sobrescribe.
  }
  const appUrl = env.APP_URL?.trim();
  if (!appUrl) {
    throw new Error("Falta APP_URL: el gateway necesita la dirección de la app para pedir un código de alta.");
  }
  await runDevicePairing({ ...options, appUrl, dataDir });
  return "device-paired";
}
