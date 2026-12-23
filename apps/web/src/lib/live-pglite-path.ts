import path from "node:path";

/**
 * Ruta de la base PGlite viva en modo live. El lanzador la pasa siempre como ruta absoluta (PGLITE_DATA_DIR en
 * el entorno del proceso). Si el proceso arranca sin ese entorno, Next toma el valor de apps/web/.env.local
 * (relativo, p. ej. ./.pglite-data), que se resuelve contra el directorio de arranque y abre una base NUEVA y
 * vacía: el gateway recibe 401 (GATEWAY_NOT_FOUND / SECRET_NOT_CONFIGURED) y ningún dato llega a la base real.
 *
 * Por eso en live no hay valor por defecto: falta o es relativa -> error de arranque con el motivo.
 */
export function resolveLivePgliteDir(env: Record<string, string | undefined>): string {
  const value = env.PGLITE_DATA_DIR?.trim() ?? "";
  if (value.length === 0) {
    throw new Error(
      "PGLITE_DATA_DIR no está definida en modo live. Arranca la app con el lanzador (scripts/launcher), que pasa la ruta absoluta de la base viva; no se abre una base nueva en silencio.",
    );
  }
  if (!path.isAbsolute(value)) {
    throw new Error(
      `PGLITE_DATA_DIR debe ser una ruta absoluta en modo live (recibida "${value}"). Una ruta relativa depende del directorio de arranque y abriría una base vacía; el lanzador ya pasa la ruta absoluta.`,
    );
  }
  return value;
}
