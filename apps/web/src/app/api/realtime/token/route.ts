import { NextResponse, type NextRequest } from "next/server";
import { requireSession } from "@/lib/auth/guard";

/* ------------------------------------------------------------------ */
/  Endpoint de emisión de tokens de realtime                           */
/* ------------------------------------------------------------------ */

/**
 * Requiere sesión con `inbox:read` (E12, hallazgo B). En modo mock devuelve un token simulado.
 * En live emitiría tokens de Ably con capacidades restringidas a la organización de la sesión;
 * esa emisión sigue pendiente de la decisión sobre Ably (`e6-jobs-realtime.md` §9).
 */
export async function POST(request: NextRequest) {
  const guard = await requireSession(request, "inbox:read");
  if (!guard.ok) return guard.response;

  return NextResponse.json({
    token: "mock-realtime-token",
    channel: "mock",
    expiresAt: Date.now() + 3600_000,
  });
}
