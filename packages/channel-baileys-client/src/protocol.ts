import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { InboundEventV1 } from "@agency/contracts";

/*
 * Protocolo entre el gateway local (apps/gateway-baileys) y el núcleo (docs/03 §7.3, docs/06 §5.3).
 * Este módulo no depende de core ni de la base: lo usan los dos lados, así que el gateway puede
 * importarlo sin arrastrar el núcleo.
 *
 * Firma: HMAC-SHA256 con el secreto compartido (`gateway.<id>.shared_secret`) sobre una cadena
 * canónica que incluye la marca de tiempo, el GATEWAY_ID, el método, la ruta y el digest del cuerpo.
 * Así una firma de un endpoint no sirve en otro y un cuerpo alterado no verifica.
 * Anti-replay: la marca de tiempo debe estar a menos de 5 minutos del reloj del receptor.
 */

export const GATEWAY_ID_HEADER = "x-gateway-id";
export const GATEWAY_TIMESTAMP_HEADER = "x-gateway-timestamp";
export const GATEWAY_SIGNATURE_HEADER = "x-gateway-signature";

/** Desfase máximo aceptado entre el reloj del gateway y el del núcleo (docs/03, paso 2). */
export const GATEWAY_MAX_SKEW_MS = 5 * 60 * 1000;

export const GATEWAY_PATHS = {
  events: "/api/webhooks/baileys-gateway",
  commands: "/api/gateway/commands",
  acks: "/api/gateway/acks",
} as const;

export type GatewayVerifyFailure =
  | "MISSING_HEADERS"
  | "BAD_TIMESTAMP"
  | "CLOCK_SKEW"
  | "SIGNATURE_MALFORMED"
  | "SIGNATURE_MISMATCH";

export interface GatewaySignInput {
  secret: string;
  gatewayId: string;
  method: string;
  path: string;
  body: string;
  timestampMs: number;
}

export function bodyDigest(body: string | Uint8Array): string {
  return createHash("sha256").update(body).digest("hex");
}

/** Cadena canónica firmada. Los campos van separados por saltos de línea; ninguno puede contener uno. */
export function canonicalString(p: {
  timestamp: string;
  gatewayId: string;
  method: string;
  path: string;
  body: string | Uint8Array;
}): string {
  return [p.timestamp, p.gatewayId, p.method.toUpperCase(), p.path, bodyDigest(p.body)].join("\n");
}

function hmacHex(secret: string, message: string): string {
  return createHmac("sha256", secret).update(message).digest("hex");
}

/** Cabeceras que el gateway añade a cada petición firmada. */
export function signGatewayRequest(p: GatewaySignInput): Record<string, string> {
  const timestamp = String(p.timestampMs);
  const signature = hmacHex(p.secret, canonicalString({ timestamp, gatewayId: p.gatewayId, method: p.method, path: p.path, body: p.body }));
  return {
    [GATEWAY_ID_HEADER]: p.gatewayId,
    [GATEWAY_TIMESTAMP_HEADER]: timestamp,
    [GATEWAY_SIGNATURE_HEADER]: `sha256=${signature}`,
  };
}

function headerValue(headers: Record<string, string | undefined>, name: string): string | undefined {
  const wanted = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === wanted) return value;
  }
  return undefined;
}

const TIMESTAMP_RE = /^\d{10,15}$/;
const SIGNATURE_RE = /^sha256=([0-9a-f]{64})$/;

/** Identificador del gateway que declara la petición (antes de verificar nada: sirve para buscar el secreto). */
export function gatewayIdFromHeaders(headers: Record<string, string | undefined>): string | null {
  const value = headerValue(headers, GATEWAY_ID_HEADER);
  return value && value.length > 0 ? value : null;
}

/**
 * Verifica una petición firmada por el gateway. Devuelve un código de fallo sin detalles internos:
 * el llamador responde 401 y registra el código.
 */
export function verifyGatewayRequest(p: {
  headers: Record<string, string | undefined>;
  method: string;
  path: string;
  body: string | Uint8Array;
  secret: string;
  now: number;
  maxSkewMs?: number;
}): { ok: true } | { ok: false; code: GatewayVerifyFailure } {
  const gatewayId = gatewayIdFromHeaders(p.headers);
  const timestamp = headerValue(p.headers, GATEWAY_TIMESTAMP_HEADER);
  const signature = headerValue(p.headers, GATEWAY_SIGNATURE_HEADER);
  if (!gatewayId || !timestamp || !signature || !p.secret) return { ok: false, code: "MISSING_HEADERS" };
  if (!TIMESTAMP_RE.test(timestamp)) return { ok: false, code: "BAD_TIMESTAMP" };
  if (Math.abs(p.now - Number(timestamp)) > (p.maxSkewMs ?? GATEWAY_MAX_SKEW_MS)) return { ok: false, code: "CLOCK_SKEW" };

  const match = SIGNATURE_RE.exec(signature);
  if (!match) return { ok: false, code: "SIGNATURE_MALFORMED" };
  const expected = hmacHex(p.secret, canonicalString({ timestamp, gatewayId, method: p.method, path: p.path, body: p.body }));
  const received = Buffer.from(match[1]!, "hex");
  const want = Buffer.from(expected, "hex");
  if (received.length !== want.length || !timingSafeEqual(received, want)) return { ok: false, code: "SIGNATURE_MISMATCH" };
  return { ok: true };
}

/* ------------------------------------------------------------------ */
/*  Cuerpos del protocolo                                             */
/* ------------------------------------------------------------------ */

export const GatewayHealthType = z.enum([
  "heartbeat",
  "qr",
  "connected",
  "disconnected",
  "session_closed",
  "suspected_block",
  "connection_replaced",
]);
export type GatewayHealthType = z.infer<typeof GatewayHealthType>;

/** Evento de salud. `detail` nunca contiene el secreto compartido; el QR viaja solo en `qr`. */
export const GatewayHealthEnvelope = z.object({
  kind: z.literal("health"),
  health: z.object({
    type: GatewayHealthType,
    detail: z.record(z.string(), z.unknown()).default({}),
  }),
});
export type GatewayHealthEnvelope = z.infer<typeof GatewayHealthEnvelope>;

export const GatewayInboundEnvelope = z.object({
  kind: z.literal("inbound"),
  event: InboundEventV1,
});
export type GatewayInboundEnvelope = z.infer<typeof GatewayInboundEnvelope>;

export const GatewayEnvelope = z.discriminatedUnion("kind", [GatewayInboundEnvelope, GatewayHealthEnvelope]);
export type GatewayEnvelope = z.infer<typeof GatewayEnvelope>;

/** Comando de envío que el núcleo entrega al gateway. `id` es el clientRef del mensaje. */
export const GatewayCommand = z.object({
  id: z.uuid(),
  jid: z.string().min(3).max(120),
  text: z.string().min(1).max(4096),
  createdAt: z.iso.datetime(),
});
export type GatewayCommand = z.infer<typeof GatewayCommand>;

/**
 * Resultado de un comando, desde el gateway:
 * - sent: el socket devolvió el id del mensaje (providerMessageId).
 * - unknown: el socket se llamó y no hay certeza (error tras el intento, o sin id). No se reintenta.
 * - not_sent INVALID_RECIPIENT: el gateway lo rechaza antes de llamar al socket (destinatario no válido). No se reintenta.
 * - not_sent RATE_LIMITED: no se envió por pausa de WhatsApp (429/403) o tope diario. El núcleo lo reintenta con backoff.
 */
/** Código de not_sent cuando el gateway no envía por pausa de WhatsApp o tope diario. Es reintentable. */
export const CODIGO_LIMITE_ENVIO = "RATE_LIMITED" as const;

export const GatewayAckBody = z.object({
  id: z.uuid(),
  result: z.discriminatedUnion("status", [
    z.object({ status: z.literal("sent"), providerMessageId: z.string().min(1).max(200) }),
    z.object({ status: z.literal("unknown"), code: z.string().min(1).max(64) }),
    z.object({ status: z.literal("not_sent"), code: z.enum(["INVALID_RECIPIENT", CODIGO_LIMITE_ENVIO]), message: z.string().max(300) }),
  ]),
});
export type GatewayAckBody = z.infer<typeof GatewayAckBody>;
export type GatewayAckResult = GatewayAckBody["result"];

export const GatewayCommandsResponse = z.object({ commands: z.array(GatewayCommand) });
export type GatewayCommandsResponse = z.infer<typeof GatewayCommandsResponse>;
