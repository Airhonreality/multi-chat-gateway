/**
 * Arranque de la instancia (hook de Next.js). En live sin variables de nivel 0 (DATABASE_URL incluida)
 * deja un error con los nombres que faltan, sin valores. No aborta el arranque: /setup debe seguir
 * disponible para completar la configuración. Las rutas protegidas fallan con 500 (nunca 401) porque
 * `getRuntime` vuelve a validar el entorno (ver lib/runtime.ts y lib/auth/better-auth.ts).
 *
 * Reporte de errores (E13): solo si SENTRY_DSN está definido (lib/log/error-reporting.ts).
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME === "edge") return;
  const { assertRuntimeConfig } = await import("@/lib/runtime");
  const { logger } = await import("@/lib/log/logger");
  const { initErrorReporting } = await import("@/lib/log/error-reporting");
  await initErrorReporting(process.env);
  try {
    assertRuntimeConfig(process.env);
  } catch (error) {
    logger.error("runtime.config_invalid", { message: error instanceof Error ? error.message : String(error) });
  }
}

/** Errores de peticiones no capturados por las rutas. Sin reporte activo, no hace nada. */
export async function onRequestError(error: unknown, request: { path?: string; method?: string }): Promise<void> {
  if (process.env.NEXT_RUNTIME === "edge") return;
  // El cliente (p. ej. el gateway) cerró la conexión a mitad: no es un fallo de la aplicación.
  const { esCancelacionDelCliente } = await import("@/lib/log/cancelacion-cliente");
  if (esCancelacionDelCliente(error)) return;
  const { getErrorReporter } = await import("@/lib/log/error-reporting");
  // Solo la ruta: el query string puede llevar tokens.
  getErrorReporter().captureException(error, { path: request.path?.split("?")[0], method: request.method });
}
