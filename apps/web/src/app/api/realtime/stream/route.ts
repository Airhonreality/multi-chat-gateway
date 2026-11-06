import { NextResponse } from "next/server";

/* ------------------------------------------------------------------ */
/  Endpoint SSE para realtime                                          */
/* ------------------------------------------------------------------ */

export async function GET(_request: Request) {
  // Sin segmento dinámico: el canal llega en la conexión, no en la ruta.
  const channel = "default";

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      // Enviar evento de conexión
      controller.enqueue(
        encoder.encode(`event: connected\ndata: ${JSON.stringify({ channel })}\n\n`),
      );

      // Mantener conexión abierta con heartbeats cada 30s
      const heartbeat = setInterval(() => {
        controller.enqueue(encoder.encode(`event: heartbeat\ndata: {}\n\n`));
      }, 30_000);

      // Limpiar al cerrar
      return () => clearInterval(heartbeat);
    },
  });

  return new NextResponse(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      "Connection": "keep-alive",
    },
  });
}
