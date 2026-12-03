import { NextResponse } from "next/server";
import { mediaKeyBelongsTo, parseMediaKey } from "@/lib/history/media-keys";
import { withSessionHistory } from "@/lib/history/session-route";
import { historyError } from "@/lib/history/responses";

/** Vida de la URL de lectura que se emite tras la comprobación de sesión (docs/08 §13.2: 5 min). */
export const MEDIA_READ_TTL_SECONDS = 300;

/**
 * GET /api/media/<key> — redirige (302) a una URL de lectura firmada de vida corta.
 * Requiere sesión con `inbox:read` y que la clave pertenezca a la organización de la sesión (si no,
 * 404 para no revelar la existencia del objeto).
 */
export async function GET(request: Request, { params }: { params: Promise<{ key: string[] }> }): Promise<Response> {
  const { key } = await params;
  const parsed = parseMediaKey(key);
  if (!parsed.ok) return historyError(404, "NOT_FOUND", "Medio no encontrado.");

  return withSessionHistory(request, "inbox:read", async ({ session, ports }) => {
    if (!mediaKeyBelongsTo(parsed.objectKey, session.organizationId)) {
      return historyError(404, "NOT_FOUND", "Medio no encontrado.");
    }
    if (!(await ports.storage.exists(parsed.objectKey))) {
      return historyError(404, "NOT_FOUND", "Medio no encontrado.");
    }
    const url = await ports.storage.readUrl(parsed.objectKey, MEDIA_READ_TTL_SECONDS);
    return NextResponse.redirect(new URL(url, request.url), {
      status: 302,
      headers: { "Cache-Control": "private, no-store" },
    });
  });
}
