import type { NextRequest } from "next/server";
import { CORRELATION_RESPONSE_HEADER, correlationIdFrom, runWithCorrelation } from "./correlation";
import { logger } from "./logger";

/**
 * Envoltorio de manejadores de ruta (E13, calidad). Ejecuta el manejador dentro de un contexto de
 * correlación y registra inicio, fin (estado y duración) y fallo. Las líneas del manejador y de sus
 * guardas llevan el mismo `correlation_id`. El proxy (`src/proxy.ts`) ya asigna la cabecera
 * `X-Request-Id` a cada petición; aquí se reutiliza.
 */

export type RouteHandler = (request: NextRequest, context: unknown) => Response | Promise<Response>;

export interface RouteLogOptions {
  /** Campos extra para las líneas del manejador, por ejemplo el id de ejecución de un job. */
  extraFields?: (request: NextRequest) => Promise<Record<string, unknown>> | Record<string, unknown>;
}

export function correlatedRoute(route: string, handler: RouteHandler, options: RouteLogOptions = {}): RouteHandler {
  return (request, context) => {
    const correlationId = correlationIdFrom(request.headers);
    return runWithCorrelation(correlationId, async () => {
      const started = Date.now();
      const method = request.method;
      const extra = (await options.extraFields?.(request)) ?? {};
      logger.info("http.handler.start", { route, method, ...extra });
      try {
        const response = await handler(request, context);
        try {
          response.headers.set(CORRELATION_RESPONSE_HEADER, correlationId);
        } catch {
          // Respuesta con cabeceras inmutables (p. ej. fetch): se omite la cabecera, no el log.
        }
        logger.info("http.handler.end", { route, method, status: response.status, duration_ms: Date.now() - started, ...extra });
        return response;
      } catch (error) {
        logger.error("http.handler.failed", { route, method, duration_ms: Date.now() - started, error, ...extra });
        throw error;
      }
    });
  };
}
