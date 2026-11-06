import { NextResponse, type NextRequest } from "next/server";
import { getRuntime } from "@/lib/runtime";
import { requireSession } from "@/lib/auth/guard";
import { conversationInOrganization } from "@/lib/auth/tenancy";
import {
  createConversationStream,
  isStreamChannel,
  parseSince,
  realtimeBusOf,
} from "@/lib/realtime-sse";

/**
 * GET /api/realtime/stream?channel=conv:<id>&since=<seq>
 *
 * SSE de una conversación. Reconexión: el navegador reenvía `Last-Event-ID` (el último seq
 * recibido, que es el `id` de cada trama); `since` tiene el mismo efecto y permite a un
 * cliente propio reanudar sin EventSource. El servidor reenvía lo que el buffer tenga por
 * encima de ese seq.
 *
 * Autorización (E12, hallazgos B y C): hace falta sesión con `inbox:read`, y la conversación
 * del canal debe pertenecer a la organización de la sesión. Si no, 403 con el mismo código
 * tanto para "de otra organización" como para "no existe": no se revela qué ids existen.
 */
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const guard = await requireSession(request, "inbox:read");
  if (!guard.ok) return guard.response;
  const { session } = guard;

  const channel = request.nextUrl.searchParams.get("channel");
  if (!isStreamChannel(channel)) {
    return Response.json({ error: { code: "BAD_CHANNEL", message: "channel debe ser conv:<uuid>" } }, { status: 400 });
  }
  const since = parseSince(request.nextUrl.searchParams.get("since"), request.headers.get("last-event-id"));
  if (since === null) {
    return Response.json({ error: { code: "BAD_SINCE", message: "since debe ser un entero >= 0" } }, { status: 400 });
  }

  const { container } = await getRuntime();
  const conversationId = channel.slice("conv:".length);
  const owned = await conversationInOrganization(container.conversations, conversationId, session.organizationId);
  if (!owned) {
    return NextResponse.json(
      { error: { code: "CHANNEL_FORBIDDEN", message: "El canal no pertenece a tu organización" } },
      { status: 403 },
    );
  }

  const stream = createConversationStream({
    bus: realtimeBusOf(container),
    channel,
    since,
    signal: request.signal,
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
