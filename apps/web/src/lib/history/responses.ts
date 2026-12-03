import { NextResponse } from "next/server";

/** Error JSON uniforme de las rutas de historial. */
export function historyError(status: number, code: string, message: string): NextResponse {
  return NextResponse.json({ error: { code, message } }, { status, headers: { "Cache-Control": "no-store" } });
}

export const HISTORY_NOT_WIRED = () =>
  historyError(501, "HISTORY_NOT_WIRED", "El historial no está cableado en este contenedor.");
