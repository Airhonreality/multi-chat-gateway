import type { LiveContainer } from "@agency/db";
import { getRuntime } from "@/lib/runtime";

/**
 * Lectura de la organización del bloque de cuenta activa. Reutiliza `InstanceRepository.getOrganization`,
 * que lee la fila dentro del contexto de tenant de esa organización (RLS de `organizations`). No hay SQL
 * nuevo ni función de migración: la sesión ya fija qué organización se consulta.
 */
export type LecturaOrganizacion = Pick<LiveContainer["instance"], "getOrganization">;

/** Nombre de la organización indicada, o null si no existe o no es visible para ella. */
export async function nombreDeOrganizacion(lectura: LecturaOrganizacion, organizationId: string): Promise<string | null> {
  const organizacion = await lectura.getOrganization(organizationId);
  return organizacion?.name ?? null;
}

/**
 * Nombre de la organización activa en el modo de datos en uso. Solo live tiene tabla de organizaciones:
 * en mock devuelve null y el bloque muestra el id. Un fallo de lectura lo recoge el llamador (leerNombreSeguro).
 */
export async function nombreOrganizacionActiva(organizationId: string): Promise<string | null> {
  const runtime = await getRuntime();
  if (runtime.mode !== "live") return null;
  return nombreDeOrganizacion(runtime.container.instance, organizationId);
}
