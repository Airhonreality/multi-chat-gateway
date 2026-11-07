import { redact } from "./redact";
import { logger } from "./logger";

/**
 * Reporte de errores opcional (E13, calidad; doc 06, nivel 2). Solo se activa si `SENTRY_DSN` está
 * definido. Sin DSN no se carga el SDK, no se envía nada y el arranque no falla.
 *
 * El SDK oficial de Next (`@sentry/nextjs`) se carga de forma diferida y se puede sustituir por un
 * cliente inyectado: así las pruebas comprueban la llamada sin red ni DSN real. Nunca se registra el
 * valor de la DSN: los logs solo indican si el reporte está activo.
 */

export interface ErrorReportingClient {
  init(options: { dsn: string; environment?: string; sendDefaultPii: false; tracesSampleRate: 0; beforeSend(event: unknown): unknown }): void;
  captureException(error: unknown, hint?: { extra?: Record<string, unknown> }): unknown;
}

export interface ErrorReporter {
  readonly enabled: boolean;
  captureException(error: unknown, context?: Record<string, unknown>): void;
}

export interface ErrorReportingEnv {
  SENTRY_DSN?: string | undefined;
  NODE_ENV?: string | undefined;
  APP_ENV?: string | undefined;
}

/** Cliente por defecto: SDK oficial, importado solo cuando hay DSN. */
export async function loadSentryClient(): Promise<ErrorReportingClient> {
  const sdk = await import("@sentry/nextjs");
  return {
    init: (options) => {
      sdk.init(options as Parameters<typeof sdk.init>[0]);
    },
    captureException: (error, hint) => sdk.captureException(error, hint),
  };
}

const disabled: ErrorReporter = {
  enabled: false,
  captureException: () => undefined,
};

let current: ErrorReporter = disabled;

/** Reporte activo de la instancia (desactivado hasta `initErrorReporting`). */
export function getErrorReporter(): ErrorReporter {
  return current;
}

/**
 * Activa el reporte si hay DSN. `loadClient` es el punto de inyección para pruebas. Si la
 * inicialización falla, se registra solo el nombre del error y el reporte queda desactivado.
 */
export async function initErrorReporting(
  env: ErrorReportingEnv,
  loadClient: () => Promise<ErrorReportingClient> = loadSentryClient,
): Promise<ErrorReporter> {
  const dsn = env.SENTRY_DSN?.trim();
  if (!dsn) {
    current = disabled;
    return current;
  }
  try {
    const client = await loadClient();
    client.init({
      dsn,
      environment: env.APP_ENV ?? env.NODE_ENV,
      sendDefaultPii: false,
      tracesSampleRate: 0,
      // Ningún evento sale con valores sensibles: se aplica la misma redacción que a los logs.
      beforeSend: (event) => redact(event),
    });
    current = {
      enabled: true,
      captureException: (error, context) => {
        client.captureException(error, context ? { extra: redact(context) as Record<string, unknown> } : undefined);
      },
    };
    logger.info("error_reporting.enabled");
  } catch (error) {
    current = disabled;
    logger.warn("error_reporting.init_failed", { error_name: error instanceof Error ? error.name : "unknown" });
  }
  return current;
}
