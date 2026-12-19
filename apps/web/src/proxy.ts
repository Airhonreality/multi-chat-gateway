import { NextResponse, type NextRequest } from "next/server";
import { CORRELATION_HEADER, CORRELATION_RESPONSE_HEADER, correlationIdFrom, runWithCorrelation } from "@/lib/log/correlation";
import { logger } from "@/lib/log/logger";

/**
 * Proxy de Next (E13, calidad): asigna un `correlation_id` a cada petición de página o API. Usa la
 * cabecera `X-Request-Id` entrante si tiene forma válida, o genera uno. El id se reenvía a los
 * manejadores como cabecera de petición (`x-request-id`) y se devuelve en la respuesta.
 *
 * Solo se registra la ruta (sin query string): los parámetros de consulta pueden llevar tokens.
 * Los recursos estáticos quedan fuera del `matcher`.
 */
export function proxy(request: NextRequest) {
  const correlationId = correlationIdFrom(request.headers);
  const headers = new Headers(request.headers);
  headers.set(CORRELATION_HEADER, correlationId);

  const response = NextResponse.next({ request: { headers } });
  response.headers.set(CORRELATION_RESPONSE_HEADER, correlationId);

  runWithCorrelation(correlationId, () => {
    logger.info("http.request", { method: request.method, path: request.nextUrl.pathname });
  });
  return response;
}

export const config = {
  // La subida de medios (/api/media-local/) queda fuera del proxy: el proxy de Next almacena en búfer solo 10 MB
  // (proxyClientMaxBodySize, por defecto) y un medio mayor llegaba truncado. La ruta comprueba la firma y el tamaño
  // (LOCAL_MEDIA_MAX_BYTES) por su cuenta. Subir el límite global dejaría bufferear hasta ese tope en todas las rutas.
  matcher: ["/((?!_next/static|_next/image|favicon.ico|api/media-local/).*)"],
};
