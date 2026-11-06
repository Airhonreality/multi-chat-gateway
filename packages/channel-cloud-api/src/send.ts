import type { OutboundMessageV1, SendError, SendErrorCode } from "@agency/contracts";
import type { FetchLike, TemplateSpec } from "./types";

export const DEFAULT_GRAPH_BASE_URL = "https://graph.facebook.com";

/** Códigos de error de Graph API que cambian la clasificación (documentación de Meta; verificar vigencia). */
const RATE_LIMIT_CODES = new Set([4, 80007, 130429, 131056]);
const WINDOW_CLOSED_CODES = new Set([131047]);
const INVALID_RECIPIENT_CODES = new Set([131030]);
const AUTH_CODES = new Set([190]);

export interface GraphPostArgs {
  fetch: FetchLike;
  url: string;
  token: string;
  body: unknown;
}

export type GraphPostResult =
  | { ok: true; providerMessageId: string | null }
  | { ok: false; error: SendError };

/** Construye el cuerpo de envío de texto. */
export function buildTextPayload(to: string, text: string) {
  return {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to,
    type: "text",
    text: { preview_url: false, body: text },
  };
}

/**
 * Construye el cuerpo de una plantilla. Valida el nombre, el idioma y el número de
 * parámetros contra la especificación local antes de enviar; un fallo aquí es permanente.
 */
export function buildTemplatePayload(
  to: string,
  msg: { name: string; language: string; params?: string[] | undefined },
  templates: Record<string, TemplateSpec>,
): { ok: true; body: unknown } | { ok: false; error: SendError } {
  const spec = templates[msg.name];
  if (!spec) return permanent("PERMANENT", `plantilla no registrada: ${msg.name}`);
  if (spec.language !== msg.language) return permanent("PERMANENT", "idioma de plantilla no coincide");
  const params = msg.params ?? [];
  if (params.length !== spec.bodyParams) {
    return permanent("PERMANENT", `la plantilla exige ${spec.bodyParams} parámetros y llegaron ${params.length}`);
  }
  const components =
    spec.bodyParams === 0
      ? []
      : [
          {
            type: "body",
            parameters: params.map((text) => ({ type: "text", text })),
          },
        ];
  return {
    ok: true,
    body: {
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to,
      type: "template",
      template: { name: msg.name, language: { code: msg.language }, components },
    },
  };
}

/** Realiza el POST y clasifica la respuesta en éxito o error transitorio/permanente. */
export async function postMessage(args: GraphPostArgs): Promise<GraphPostResult> {
  let res: { status: number; text(): Promise<string> };
  try {
    res = await args.fetch(args.url, {
      method: "POST",
      headers: {
        authorization: `Bearer ${args.token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(args.body),
    });
  } catch {
    // Sin respuesta: el envío puede o no haber llegado. Reintentar es seguro solo con
    // reconciliación por clientRef (webhook de estado); el adaptador no lo asume.
    return { ok: false, error: { code: "TRANSIENT", message: "sin respuesta de Graph API", retryable: true } };
  }

  const text = await res.text();

  if (res.status >= 200 && res.status < 300) {
    let json: { messages?: Array<{ id?: unknown }> };
    try {
      json = JSON.parse(text) as { messages?: Array<{ id?: unknown }> };
    } catch {
      // Éxito HTTP con cuerpo no interpretable: el mensaje podría haberse enviado. No reintentar a ciegas.
      return {
        ok: false,
        error: { code: "UNKNOWN", message: "respuesta de éxito no interpretable", retryable: false },
      };
    }
    const id = json.messages?.[0]?.id;
    const providerMessageId = typeof id === "string" && id.length > 0 ? id : null;
    return { ok: true, providerMessageId };
  }

  if (res.status === 429) {
    return { ok: false, error: { code: "RATE_LIMITED", message: "límite de envíos alcanzado", retryable: true, providerCode: String(res.status) } };
  }
  if (res.status >= 500) {
    return { ok: false, error: { code: "TRANSIENT", message: `error transitorio de Graph API (${res.status})`, retryable: true, providerCode: String(res.status) } };
  }
  if (res.status === 401 || res.status === 403) {
    return { ok: false, error: { code: "UNAUTHORIZED", message: "credenciales rechazadas", retryable: false, providerCode: String(res.status) } };
  }
  return classifyGraphError(res.status, text);
}

function classifyGraphError(status: number, text: string): GraphPostResult {
  let code: number | undefined;
  let message = `error de validación de Graph API (${status})`;
  try {
    const body = JSON.parse(text) as { error?: { code?: unknown; message?: unknown } };
    if (typeof body.error?.code === "number") code = body.error.code;
    if (typeof body.error?.message === "string") message = body.error.message.slice(0, 300);
  } catch {
    // Cuerpo no JSON: se usa el mensaje genérico.
  }
  const providerCode = code !== undefined ? String(code) : String(status);

  if (code !== undefined && AUTH_CODES.has(code)) {
    return { ok: false, error: { code: "UNAUTHORIZED", message, retryable: false, providerCode } };
  }
  if (code !== undefined && RATE_LIMIT_CODES.has(code)) {
    return { ok: false, error: { code: "RATE_LIMITED", message, retryable: true, providerCode } };
  }
  if (code !== undefined && WINDOW_CLOSED_CODES.has(code)) {
    return { ok: false, error: { code: "WINDOW_CLOSED", message, retryable: false, providerCode } };
  }
  if (code !== undefined && INVALID_RECIPIENT_CODES.has(code)) {
    return { ok: false, error: { code: "INVALID_NUMBER", message, retryable: false, providerCode } };
  }
  return { ok: false, error: { code: "PERMANENT", message, retryable: false, providerCode } };
}

/** Errores de validación local: nunca llegan a la red. */
export function permanent(code: SendErrorCode, message: string): { ok: false; error: SendError } {
  return { ok: false, error: { code, message, retryable: false } };
}

/** Tipos de contenido que este adaptador sabe enviar. */
export function isSupportedOutbound(msg: OutboundMessageV1): boolean {
  return msg.content.type === "text" || msg.content.type === "template";
}
