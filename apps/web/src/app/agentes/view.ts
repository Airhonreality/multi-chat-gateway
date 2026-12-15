import { AgentesAdminError } from "@agency/core";
import { strings } from "@/lib/strings";

/*
 * Mapeos puros de la vista de /agentes: formato de versión, estados y traducción de los códigos de
 * error de core a texto de interfaz. Sin React ni base, para probarlos con vitest.
 */

const T = strings.agentesPage;

/** Rellena `{clave}` en una plantilla de strings.ts. Las claves que no están en `valores` quedan tal cual. */
export function rellenar(plantilla: string, valores: Record<string, string | number>): string {
  return plantilla.replace(/\{(\w+)\}/g, (coincidencia, clave: string) =>
    Object.prototype.hasOwnProperty.call(valores, clave) ? String(valores[clave]) : coincidencia,
  );
}

/** "v3" para una versión publicada; texto de "sin versión" si no hay ninguna. */
export function formatoVersion(version: number | null): string {
  return version === null ? T.agentes.noVersion : `v${version}`;
}

export function estadoAgente(version: number | null): string {
  return version === null ? T.agentes.notPublished : T.agentes.published;
}

export function estadoFlujo(activo: boolean): string {
  return activo ? T.flujos.active : T.flujos.inactive;
}

/**
 * Solo los nombres de los secretos que referencia una fuente. Las referencias llegan como `unknown`
 * desde core: se descartan las que no tengan la forma esperada. Nunca se lee un valor de secreto.
 */
export function nombresDeSecretos(referencias: readonly unknown[]): string[] {
  const nombres: string[] = [];
  for (const ref of referencias) {
    if (ref && typeof ref === "object" && "secreto" in ref && typeof ref.secreto === "string") {
      nombres.push(ref.secreto);
    }
  }
  return nombres;
}

/**
 * Texto para un error de una acción de /agentes. Solo los errores de dominio (AgentesAdminError) se
 * traducen; cualquier otro error se muestra como genérico para no filtrar detalles internos.
 */
export function mensajeDeError(error: unknown, slug?: string): string {
  if (!(error instanceof AgentesAdminError)) return T.genericError;
  switch (error.codigo) {
    case "VERSION_NO_PUBLICADA":
      return rellenar(T.flujos.noVersion, { slug: slug ?? "" });
    case "FLUJO_NO_ENCONTRADO":
      return rellenar(T.flujos.notFound, { slug: slug ?? "" });
    case "HERRAMIENTA_NO_SOLO_LECTURA":
      return T.herramientas.writeRejected;
    case "HERRAMIENTA_INEXISTENTE":
    case "FUENTE_NO_ENCONTRADA":
      return T.herramientas.notFound;
    default:
      return T.genericError;
  }
}
