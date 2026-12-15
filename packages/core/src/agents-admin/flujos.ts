import { FlowDefinition, type AgentDefinition } from "@agency/contracts";
import { AgentesAdminError, lanzarProblemas, type ProblemaAgentes } from "./errors";
import { contentHash } from "./hash";
import { definicionesDisponibles, indexarAgentes, indexarFlujos } from "./indice";
import type { AgentesAdminDeps, OpcionesPublicacion } from "./ports";
import { herramientasActivas, cargarRegistro, type RegistroOrganizacion } from "./registro";
import { validateFlow } from "../flows/validate";

/*
 * Casos de uso de flujos. Pasan por validateFlow (núcleo) y exigen que cada agente referenciado
 * tenga versión publicada: un flujo nunca apunta a un agente en borrador.
 */

export interface PublicacionFlujo {
  id: string;
  version: number;
  contentHash: string;
  creada: boolean;
}

/** Valida la forma de un flujo. Lanza FLUJO_DEFINICION_INVALIDA con los problemas de forma. */
export function parsearFlujo(entrada: unknown): FlowDefinition {
  const resultado = FlowDefinition.safeParse(entrada);
  if (!resultado.success) {
    const problemas: ProblemaAgentes[] = resultado.error.issues.map((i) => ({
      codigo: "FLUJO_DEFINICION_INVALIDA",
      mensaje: `${i.path.map(String).join(".") || "(raíz)"}: ${i.message}`,
    }));
    throw new AgentesAdminError("FLUJO_DEFINICION_INVALIDA", "La definición del flujo no es válida", problemas);
  }
  return resultado.data;
}

/**
 * Comprueba un flujo contra los agentes publicados y el registro. Devuelve los problemas: primero
 * los de referencias (agente inexistente o sin versión publicada) y, si no hay, los del validador.
 * Cada problema del validador se reporta como FLUJO_INVALIDO con su detalle original.
 */
export function problemasDeFlujo(
  definicion: FlowDefinition,
  agentes: Map<string, AgentDefinition | null>,
  registro: RegistroOrganizacion,
): ProblemaAgentes[] {
  const referencias: ProblemaAgentes[] = [];
  const vistos = new Set<string>();
  for (const nodo of definicion.nodos) {
    if (vistos.has(nodo.agenteId)) continue;
    vistos.add(nodo.agenteId);
    if (!agentes.has(nodo.agenteId)) {
      referencias.push({ codigo: "AGENTE_NO_ENCONTRADO", mensaje: `El agente ${nodo.agenteId} no existe`, detalles: nodo.agenteId });
    } else if (agentes.get(nodo.agenteId) === null) {
      referencias.push({
        codigo: "VERSION_NO_PUBLICADA",
        mensaje: `El agente ${nodo.agenteId} no tiene versión publicada`,
        detalles: nodo.agenteId,
      });
    }
  }
  if (referencias.length > 0) return referencias;

  const publicados = new Map<string, AgentDefinition>();
  for (const [slug, def] of agentes) if (def) publicados.set(slug, def);
  const catalogo = { agents: publicados, tools: herramientasActivas(registro) };
  return validateFlow(definicion, catalogo).map((issue) => ({
    codigo: "FLUJO_INVALIDO",
    mensaje: issue.mensaje,
    detalles: issue,
  }));
}

export async function crearFlujo(
  organizationId: string,
  entrada: unknown,
  deps: AgentesAdminDeps,
  opciones: OpcionesPublicacion = {},
): Promise<PublicacionFlujo> {
  const definicion = parsearFlujo(entrada);
  const flujos = await indexarFlujos(organizationId, deps.flows);
  if (flujos.has(definicion.id)) throw new AgentesAdminError("FLUJO_DUPLICADO", `Ya existe un flujo con id ${definicion.id}`);
  for (const existente of flujos.values()) {
    if (existente.registro.name === definicion.nombre) {
      throw new AgentesAdminError("FLUJO_DUPLICADO", `Ya existe un flujo llamado "${definicion.nombre}"`);
    }
  }
  const agentes = definicionesDisponibles(await indexarAgentes(organizationId, deps.agents));
  const registro = await cargarRegistro(organizationId, deps.tools);
  lanzarProblemas(problemasDeFlujo(definicion, agentes, registro));

  const { version } = await deps.flows.create(organizationId, {
    config: definicion,
    createdByMembershipId: opciones.createdByMembershipId ?? null,
  });
  return { id: definicion.id, version: version.version, contentHash: version.contentHash, creada: true };
}

export async function publicarVersionFlujo(
  organizationId: string,
  flujoId: string,
  entrada: unknown,
  deps: AgentesAdminDeps,
  opciones: OpcionesPublicacion = {},
): Promise<PublicacionFlujo> {
  const definicion = parsearFlujo(entrada);
  if (definicion.id !== flujoId) {
    throw new AgentesAdminError("FLUJO_ID_NO_COINCIDE", `El id ${definicion.id} no coincide con el flujo ${flujoId}`);
  }
  const flujos = await indexarFlujos(organizationId, deps.flows);
  const actual = flujos.get(flujoId);
  if (!actual) throw new AgentesAdminError("FLUJO_NO_ENCONTRADO", `Flujo no encontrado: ${flujoId}`);

  const agentes = definicionesDisponibles(await indexarAgentes(organizationId, deps.agents));
  const registro = await cargarRegistro(organizationId, deps.tools);
  lanzarProblemas(problemasDeFlujo(definicion, agentes, registro));

  const hash = contentHash(definicion);
  if (actual.publicada && actual.publicada.contentHash === hash) {
    return { id: flujoId, version: actual.publicada.version, contentHash: hash, creada: false };
  }
  const version = await deps.flows.publishVersion(organizationId, actual.registro.id, {
    config: definicion,
    createdByMembershipId: opciones.createdByMembershipId ?? null,
  });
  return { id: flujoId, version: version.version, contentHash: version.contentHash, creada: true };
}
