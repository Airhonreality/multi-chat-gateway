import { NextResponse } from "next/server";

/* ------------------------------------------------------------------ */
/  Endpoint de emisión de tokens de realtime                           */
/* ------------------------------------------------------------------ */

export async function POST(
  _request: Request,
) {
  // En modo mock, devolver un token simulado
  // En modo live, este endpoint emitiría tokens de Ably con capacidades restringidas
  return NextResponse.json({
    token: "mock-realtime-token",
    channel: "mock",
    expiresAt: Date.now() + 3600_000,
  });
}
