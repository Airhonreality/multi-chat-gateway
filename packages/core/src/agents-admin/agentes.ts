import { AgentDefinition } from "@agency/contracts";
import { AgentesAdminError, lanzarProblemas, type ProblemaAgentes } from "./errors";
import { contentHash } from "./hash";
import { indexarAgentes, type AgenteIndexado } from "./indice";
import type { AgentesAdminDeps, OpcionesPublicacion } from "./ports";
import { cargarRegistro, type RegistroOrganizacion } from "./registro";

/*
 * Casos de uso de agentes: crear, publicar una versión nueva y comprobar herramientas.
 * Nada se escribe si la definición no valida o si alguna herramienta no está activa.
 */

export interface PublicacionAgente {
  /** Id de la definición (slug). */
  id: string;
  version: number;
  contentHash: string;
  /** false si el contenido ya era la versión publicada: no se creó versión nueva. */
  creada: boolean;
}

/** Valida la forma de una definición de agente. Lanza AGENTE_INVALIDO con la lista de problemas. */
export function parsearAgente(entrada: unknown): AgentDefinition {
  const resultado = AgentDefinition.safeParse(entrada);
  if (!resultado.success) {
    const problemas: ProblemaAgentes[] = resultado.error.issues.map((i) => ({
      codigo: "AGENTE_INVALIDO",
      mensaje: `${i.path.map(String).join(".") || "(raíz)"}: ${i.message}`,
    }));
    throw new AgentesAdminError("AGENTE_INVALIDO", "La definición del agente no es válida", problemas);
  }
  return resultado.data;
}

/** Problemas de herramientas de un agente: inexistentes o inactivas. Vacío si todas están activas. */
export function problemasDeHerramientas(herramientas: readonly string[], registro: RegistroOrganizacion): ProblemaAgentes[] {
  const problemas: ProblemaAgentes[] = [];
  for (const id of herramientas) {
    const entrada = registro.herramientas.get(id);
    if (!entrada) {
      problemas.push({ codigo: "HERRAMIENTA_INEXISTENTE", mensaje: `La herramienta ${id} no existe en el registro`, detalles: id });
    } else if (!entrada.activa) {
      problemas.push({ codigo: "HERRAMIENTA_INACTIVA", mensaje: `La herramienta ${id} está deshabilitada`, detalles: id });
    }
  }
  return problemas;
}

/** Crea el agente con su primera versión, tras validarlo contra el registro de la organización. */
export async function crearAgente(
  organizationId: string,
  entrada: unknown,
  deps: AgentesAdminDeps,
  opciones: OpcionesPublicacion = {},
): Promise<PublicacionAgente> {
  const definicion = parsearAgente(entrada);
  const indice = await indexarAgentes(organizationId, deps.agents);
  if (indice.has(definicion.id)) {
    throw new AgentesAdminError("AGENTE_DUPLICADO", `Ya existe un agente con id ${definicion.id}`);
  }
  for (const existente of indice.values()) {
    if (existente.registro.name === definicion.nombre) {
      throw new AgentesAdminError("AGENTE_DUPLICADO", `Ya existe un agente llamado "${definicion.nombre}"`);
    }
  }
  const registro = await cargarRegistro(organizationId, deps.tools);
  lanzarProblemas(problemasDeHerramientas(definicion.herramientas, registro));

  const { version } = await deps.agents.create(organizationId, {
    config: definicion,
    createdByMembershipId: opciones.createdByMembershipId ?? null,
  });
  return { id: definicion.id, version: version.version, contentHash: version.contentHash, creada: true };
}

/**
 * Publica una versión nueva de un agente existente. Si el contenido coincide con la versión
 * publicada, no crea nada y devuelve esa versión (creada: false).
 */
export async function publicarVersionAgente(
  organizationId: string,
  agenteId: string,
  entrada: unknown,
  deps: AgentesAdminDeps,
  opciones: OpcionesPublicacion = {},
): Promise<PublicacionAgente> {
  const definicion = parsearAgente(entrada);
  if (definicion.id !== agenteId) {
    throw new AgentesAdminError("AGENTE_ID_NO_COINCIDE", `El id ${definicion.id} no coincide con el agente ${agenteId}`);
  }
  const indice = await indexarAgentes(organizationId, deps.agents);
  const actual: AgenteIndexado | undefined = indice.get(agenteId);
  if (!actual) throw new AgentesAdminError("AGENTE_NO_ENCONTRADO", `Agente no encontrado: ${agenteId}`);

  const registro = await cargarRegistro(organizationId, deps.tools);
  lanzarProblemas(problemasDeHerramientas(definicion.herramientas, registro));

  const hash = contentHash(definicion);
  if (actual.publicada && actual.publicada.contentHash === hash) {
    return { id: agenteId, version: actual.publicada.version, contentHash: hash, creada: false };
  }
  const version = await deps.agents.publishVersion(organizationId, actual.registro.id, {
    config: definicion,
    createdByMembershipId: opciones.createdByMembershipId ?? null,
  });
  return { id: agenteId, version: version.version, contentHash: version.contentHash, creada: true };
}
