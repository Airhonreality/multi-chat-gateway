import { NextResponse, type NextRequest } from "next/server";
import { getRuntime } from "@/lib/runtime";
import { requireSession } from "@/lib/auth/guard";
import { conversationInOrganization } from "@/lib/auth/tenancy";
import { logger } from "@/lib/log/logger";
import { ablyAdapterOf, ablyErrorCode, currentRealtimeMode } from "@/lib/realtime/mode";
import { tokenScopeFor } from "@/lib/realtime/token-scope";

/* ------------------------------------------------------------------ */
/  Endpoint de emisión de tokens de realtime                           */
/* ------------------------------------------------------------------ */

export const dynamic = "force-dynamic";

/**
 * REALTIME_MODE=sse (por defecto): POST devuelve el token simulado de siempre, sin cambios, y
 * GET responde 404 (no existe fuera de Ably).
 *
 * REALTIME_MODE=ably (docs/03-mensajeria.md §6.1): GET y POST devuelven un TokenRequest de Ably
 * firmado con capacidad `subscribe` solo sobre `org:{orgId}:inbox` y las conversaciones pedidas
 * (`?conversationId=<uuid>`, repetible). La organización de la sesión es la única admitida:
 * otra organización, u otra conversación, responde 403 con el mismo código que "no existe".
 */
export async function POST(request: NextRequest) {
  if (currentRealtimeMode() === "ably") return issueAblyToken(request);

  const guard = await requireSession(request, "inbox:read");
  if (!guard.ok) return guard.response;

  return NextResponse.json({
    token: "mock-realtime-token",
    channel: "mock",
    expiresAt: Date.now() + 3600_000,
  });
}

export async function GET(request: NextRequest) {
  if (currentRealtimeMode() !== "ably") {
    return NextResponse.json({ error: { code: "NOT_FOUND", message: "No encontrado" } }, { status: 404 });
  }
  return issueAblyToken(request);
}

async function issueAblyToken(request: NextRequest) {
  const guard = await requireSession(request, "inbox:read");
  if (!guard.ok) return guard.response;
  const { session } = guard;

  const scope = tokenScopeFor(request.nextUrl.searchParams, session.organizationId);
  if (!scope.ok) {
    return NextResponse.json({ error: { code: scope.code, message: scope.message } }, { status: scope.status });
  }

  const { container } = await getRuntime();
  for (const conversationId of scope.conversationIds) {
    const owned = await conversationInOrganization(container.conversations, conversationId, session.organizationId);
    if (!owned) {
      return NextResponse.json(
        { error: { code: "CHANNEL_FORBIDDEN", message: "El canal no pertenece a tu organización" } },
        { status: 403 },
      );
    }
  }

  let adapter: ReturnType<typeof ablyAdapterOf>;
  try {
    adapter = ablyAdapterOf(container.realtime);
  } catch {
    logger.error("realtime.token_unavailable", { reason: "adapter_missing" });
    return realtimeUnavailable();
  }

  try {
    const issued = await adapter.createTokenRequest({
      organizationId: scope.organizationId,
      conversationIds: scope.conversationIds,
    });
    return NextResponse.json({ provider: "ably", ...issued }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    logger.error("realtime.token_failed", { code: ablyErrorCode(error) });
    return realtimeUnavailable();
  }
}

function realtimeUnavailable() {
  return NextResponse.json(
    { error: { code: "REALTIME_UNAVAILABLE", message: "Realtime no disponible" } },
    { status: 503, headers: { "Cache-Control": "no-store" } },
  );
}
