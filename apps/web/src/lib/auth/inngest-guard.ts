import { createHmac, timingSafeEqual } from "node:crypto";
import { Buffer } from "node:buffer";
import { NextRequest, NextResponse } from "next/server";
import { logger } from "@/lib/log/logger";
import { mockSessionEnabled, type SessionEnv } from "./session";

/**
 * Guarda de `/api/inngest` (E12, hallazgo B). En live solo pasan las peticiones firmadas por el
 * servidor de Inngest con `INNGEST_SIGNING_KEY`. En mock (DATA_MODE=mock, no producción) la ruta
 * queda abierta, igual que el simulador.
 *
 * Esquema de firma, el mismo que usa el SDK de Inngest (`inngest` 4.26.2, `helpers/net` y
 * `components/InngestCommHandler`):
 *   - cabecera `x-inngest-signature: t=<unix segundos>&s=<hex>`;
 *   - s = HMAC-SHA256(clave, datos + t), con la clave sin el prefijo `signkey-<entorno>-`;
 *   - datos: "" en GET; en POST/PUT, el JSON canonicalizado del cuerpo (claves ordenadas);
 *   - la marca de tiempo caduca a los 5 minutos.
 * La prueba `auth-inngest-guard.spec.ts` comprueba que coincide con la firma que produce el SDK.
 */

export const INNGEST_SIGNATURE_HEADER = "x-inngest-signature";
const MAX_SKEW_MS = 5 * 60 * 1000;

export interface InngestGuardEnv extends SessionEnv {
  INNGEST_SIGNING_KEY?: string | undefined;
}

/** JSON con claves ordenadas, como el canonicalizado que firma Inngest. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  const record = value as Record<string, unknown>;
  const members = Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`);
  return `{${members.join(",")}}`;
}

export interface SignatureCheck {
  header: string | null;
  method: string;
  rawBody: string;
  signingKey: string;
  nowMs: number;
}

/** Comprueba la firma. Cualquier formato raro, clave vacía o caducidad es un rechazo (false). */
export function verifyInngestSignature(check: SignatureCheck): boolean {
  if (!check.header || !check.signingKey) return false;
  const params = new URLSearchParams(check.header);
  const timestamp = params.get("t") ?? "";
  const signature = params.get("s") ?? "";
  if (!timestamp || !signature) return false;

  const ts = Number.parseInt(timestamp, 10);
  if (!Number.isFinite(ts) || Math.abs(check.nowMs - ts * 1000) > MAX_SKEW_MS) return false;

  let data = "";
  if ((check.method === "POST" || check.method === "PUT") && check.rawBody !== "") {
    try {
      data = canonicalJson(JSON.parse(check.rawBody));
    } catch {
      return false;
    }
  }

  const key = check.signingKey.replace(/^signkey-[\w]+-/, "");
  const expected = createHmac("sha256", key).update(data).update(timestamp).digest("hex");
  const a = Buffer.from(expected);
  const b = Buffer.from(signature);
  return a.length === b.length && timingSafeEqual(a, b);
}

function deny(request: Request, reason: "no_signing_key" | "invalid_signature"): NextResponse {
  logger.warn("inngest.denied", { method: request.method, path: new URL(request.url).pathname, reason });
  return NextResponse.json(
    { error: { code: "UNAUTHENTICATED", message: "Petición no firmada por Inngest" } },
    { status: 401 },
  );
}

/** Manejador del SDK: recibe la petición y el contexto de ruta que le pasa Next (sin usar aquí). */
type Handler<Ctx> = (request: NextRequest, context: Ctx) => Promise<Response>;

/**
 * Aplica la guarda y delega en el manejador del SDK. En POST/PUT lee el cuerpo una vez para
 * verificar la firma y lo reenvía íntegro al manejador.
 */
export async function guardInngestRequest<Ctx>(
  request: NextRequest,
  env: InngestGuardEnv,
  handler: Handler<Ctx>,
  context: Ctx,
): Promise<Response> {
  if (mockSessionEnabled(env)) return handler(request, context);

  const signingKey = env.INNGEST_SIGNING_KEY;
  if (!signingKey) return deny(request, "no_signing_key");

  const hasBody = request.method === "POST" || request.method === "PUT";
  const rawBody = hasBody ? await request.text() : "";
  const ok = verifyInngestSignature({
    header: request.headers.get(INNGEST_SIGNATURE_HEADER),
    method: request.method,
    rawBody,
    signingKey,
    nowMs: Date.now(),
  });
  if (!ok) return deny(request, "invalid_signature");

  const forwarded = hasBody
    ? new NextRequest(request.url, { method: request.method, headers: request.headers, body: rawBody })
    : request;
  return handler(forwarded, context);
}
