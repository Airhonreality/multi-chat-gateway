import { type NextRequest } from "next/server";
import { getRuntime } from "@/lib/runtime";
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
 */
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const channel = request.nextUrl.searchParams.get("channel");
  if (!isStreamChannel(channel)) {
    return Response.json({ error: { code: "BAD_CHANNEL", message: "channel debe ser conv:<uuid>" } }, { status: 400 });
  }
  const since = parseSince(request.nextUrl.searchParams.get("since"), request.headers.get("last-event-id"));
  if (since === null) {
    return Response.json({ error: { code: "BAD_SINCE", message: "since debe ser un entero >= 0" } }, { status: 400 });
  }

  const { container } = await getRuntime();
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
