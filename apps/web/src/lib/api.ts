import { NextResponse } from "next/server";
import { z } from "zod";
import type { UseCaseError, UseCaseErrorCode } from "@agency/core";
import type { MockContainer } from "@agency/mock";
import { buildInboxView } from "@/lib/inbox-view";

const STATUS_BY_CODE: Record<UseCaseErrorCode, number> = {
  NOT_FOUND: 404,
  CONCURRENT_UPDATE: 409,
  INVALID_TRANSITION: 409,
  DRAFT_NOT_PENDING: 409,
  SCOPE_MISMATCH: 422,
  SIGNATURE_INVALID: 422,
  WINDOW_CLOSED: 422,
  NO_CONTACT: 422,
  EMPTY_BODY: 422,
  EMPTY_QUOTE: 422,
  INVALID_QUANTITY: 422,
  CATALOG_ITEM_NOT_FOUND: 422,
  CATALOG_ITEM_UNAVAILABLE: 422,
  PRICE_UNAVAILABLE: 422,
  CURRENCY_MISMATCH: 422,
  MESSAGE_NOT_RETRYABLE: 422,
  INVALID_INPUT: 422,
};

/** Respuesta de error con el código de caso de uso. */
export function useCaseError(error: UseCaseError): NextResponse {
  return NextResponse.json({ error }, { status: STATUS_BY_CODE[error.code] ?? 422 });
}

/** Respuesta de error de validación del cuerpo o de la URL. */
export function badRequest(message: string): NextResponse {
  return NextResponse.json({ error: { code: "BAD_REQUEST", message } }, { status: 400 });
}

/** Lee y valida el cuerpo JSON con un esquema Zod. */
export async function readBody<T extends z.ZodType>(
  request: Request,
  schema: T,
): Promise<{ ok: true; data: z.infer<T> } | { ok: false; response: NextResponse }> {
  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return { ok: false, response: badRequest("El cuerpo debe ser JSON") };
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    return { ok: false, response: badRequest(parsed.error.issues.map((i) => i.message).join("; ")) };
  }
  return { ok: true, data: parsed.data };
}

/** Vista de la bandeja tras una mutación; el cliente la usa para repintar. */
export async function viewAfter(
  container: MockContainer,
  conversationId: string | null,
  organizationId: string,
): Promise<NextResponse> {
  return NextResponse.json({ view: await buildInboxView(container, conversationId, organizationId) });
}
