import { createHash } from "node:crypto";
import { parseMediaKey, mediaKeyBelongsTo } from "@/lib/history/media-keys";
import { withSessionHistory } from "@/lib/history/session-route";
import { historyError } from "@/lib/history/responses";
import { getRuntime } from "@/lib/runtime";
import { historyPortsOf } from "@/lib/history/ports";
import { LOCAL_MEDIA_MAX_BYTES, localMediaEnabled, rejectUnlessSigned } from "@/lib/history/local-media-route";
import { logger } from "@/lib/log/logger";

type KeyParams = { params: Promise<{ key: string[] }> };

/**
 * PUT /api/media-local/<key>?exp&sig — escribe bytes del medio en el adaptador `fs` (solo con
 * MEDIA_STORAGE=fs; si no, 404). La URL debe estar firmada para PUT (403 si no). El cuerpo debe
 * coincidir con el sha256 de la clave (422 si no).
 */
export async function PUT(request: Request, { params }: KeyParams): Promise<Response> {
  if (!localMediaEnabled()) return historyError(404, "NOT_FOUND", "No disponible con este almacenamiento.");
  const { key } = await params;
  const parsed = parseMediaKey(key);
  if (!parsed.ok) return historyError(404, "NOT_FOUND", "Medio no encontrado.");

  const denied = rejectUnlessSigned(request, "PUT", parsed.objectKey);
  if (denied) return denied;

  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > LOCAL_MEDIA_MAX_BYTES) return historyError(413, "PAYLOAD_TOO_LARGE", "Medio demasiado grande.");

  const bytes = new Uint8Array(await request.arrayBuffer());
  if (bytes.byteLength > LOCAL_MEDIA_MAX_BYTES) return historyError(413, "PAYLOAD_TOO_LARGE", "Medio demasiado grande.");
  if (createHash("sha256").update(bytes).digest("hex") !== parsed.sha256) {
    return historyError(422, "CHECKSUM_MISMATCH", "El contenido no coincide con el sha256 de la clave.");
  }

  try {
    const runtime = await getRuntime();
    const ports = historyPortsOf(runtime.container);
    if (!ports?.localMedia) return historyError(501, "HISTORY_NOT_WIRED", "El adaptador local no está cableado.");
    const mimeType = request.headers.get("content-type") ?? "application/octet-stream";
    await ports.localMedia.write(parsed.objectKey, bytes, mimeType);
    return Response.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    logger.error("media.local.write_failed", { error: error instanceof Error ? error.name : "unknown" });
    return historyError(503, "STORAGE_UNAVAILABLE", "El almacenamiento no está disponible.");
  }
}

/**
 * GET /api/media-local/<key>?exp&sig — sirve los bytes del medio. Exige firma GET válida (403) y
 * sesión con `inbox:read` cuya organización sea la de la clave (403 si no lo es).
 */
export async function GET(request: Request, { params }: KeyParams): Promise<Response> {
  if (!localMediaEnabled()) return historyError(404, "NOT_FOUND", "No disponible con este almacenamiento.");
  const { key } = await params;
  const parsed = parseMediaKey(key);
  if (!parsed.ok) return historyError(404, "NOT_FOUND", "Medio no encontrado.");

  const denied = rejectUnlessSigned(request, "GET", parsed.objectKey);
  if (denied) return denied;

  return withSessionHistory(request, "inbox:read", async ({ session, ports }) => {
    if (!mediaKeyBelongsTo(parsed.objectKey, session.organizationId)) {
      return historyError(403, "FORBIDDEN", "El medio no pertenece a esta organización.");
    }
    if (!ports.localMedia) return historyError(501, "HISTORY_NOT_WIRED", "El adaptador local no está cableado.");
    const found = await ports.localMedia.read(parsed.objectKey);
    if (!found) return historyError(404, "NOT_FOUND", "Medio no encontrado.");
    return new Response(new Uint8Array(found.bytes), {
      status: 200,
      headers: {
        "Content-Type": found.mimeType,
        "Content-Length": String(found.bytes.byteLength),
        "Cache-Control": "private, max-age=300",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'; sandbox",
      },
    });
  });
}
