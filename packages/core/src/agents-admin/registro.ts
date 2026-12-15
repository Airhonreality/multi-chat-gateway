import type { ToolDefinition, ToolOrigin } from "@agency/contracts";
import { internalToolProvider } from "../ai/tools";
import type { FuenteConHerramientas, FuenteTipo, HerramientaFuenteRegistro, ToolSourceRepositoryPort } from "./ports";

/*
 * Vista del registro de herramientas de una organización: las internas (siempre activas) más las
 * de cada fuente. Una herramienta cuenta como activa si su fuente y ella misma están habilitadas.
 */

export interface HerramientaEnRegistro {
  def: ToolDefinition;
  activa: boolean;
}

export interface RegistroOrganizacion {
  herramientas: Map<string, HerramientaEnRegistro>;
  fuentes: FuenteConHerramientas[];
}

/** Límites por defecto de las herramientas de fuentes (el registro no guarda tiempo ni tamaño). */
const TIMEOUT_POR_DEFECTO_MS = 5_000;
const MAX_RESULTADO_POR_DEFECTO_BYTES = 64_000;

/** Definición de registro para una herramienta de fuente persistida. */
export function definicionDeFuente(origen: FuenteTipo, herramienta: HerramientaFuenteRegistro): ToolDefinition {
  return {
    id: herramienta.toolId,
    origen: origen as ToolOrigin,
    descripcion: herramienta.toolId,
    inputSchema: herramienta.inputSchema,
    readOnly: herramienta.readOnly,
    timeoutMs: TIMEOUT_POR_DEFECTO_MS,
    maxResultBytes: MAX_RESULTADO_POR_DEFECTO_BYTES,
  };
}

export async function cargarRegistro(organizationId: string, tools: ToolSourceRepositoryPort): Promise<RegistroOrganizacion> {
  const herramientas = new Map<string, HerramientaEnRegistro>();
  for (const def of internalToolProvider.list()) herramientas.set(def.id, { def, activa: true });

  const fuentes = await tools.list(organizationId);
  for (const fuente of fuentes) {
    for (const herramienta of fuente.tools) {
      herramientas.set(herramienta.toolId, {
        def: definicionDeFuente(fuente.source.kind, herramienta),
        activa: fuente.source.enabled && herramienta.enabled,
      });
    }
  }
  return { herramientas, fuentes };
}

/** Solo las herramientas activas, para validar flujos (validateFlow ignora el resto). */
export function herramientasActivas(registro: RegistroOrganizacion): Map<string, ToolDefinition> {
  const mapa = new Map<string, ToolDefinition>();
  for (const [id, entrada] of registro.herramientas) if (entrada.activa) mapa.set(id, entrada.def);
  return mapa;
}
