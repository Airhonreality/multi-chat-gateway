/**
 * Arranque de la instancia (hook de Next.js). En live sin variables de nivel 0 (DATABASE_URL incluida)
 * deja un error con los nombres que faltan, sin valores. No aborta el arranque: /setup debe seguir
 * disponible para completar la configuración. Las rutas protegidas fallan con 500 (nunca 401) porque
 * `getRuntime` vuelve a validar el entorno (ver lib/runtime.ts y lib/auth/better-auth.ts).
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME === "edge") return;
  const { assertRuntimeConfig } = await import("@/lib/runtime");
  const { logger } = await import("@/lib/log/logger");
  try {
    assertRuntimeConfig(process.env);
  } catch (error) {
    logger.error("runtime.config_invalid", { message: error instanceof Error ? error.message : String(error) });
  }
}
