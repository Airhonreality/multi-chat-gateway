import { sql } from "drizzle-orm";
import { repararOrdenHistorial, type RepararOrdenHistorialOutput } from "@agency/core";
import { type DbClient } from "./connection";
import { crearUnidadDeTrabajo } from "./live-container";
import { medirInvariantesHistorial, type InvariantesHistorial } from "./invariantes-historial";

/**
 * Entrada de base de la etapa de reparación del orden del historial (R2, D111). Es el adaptador que une la etapa de core
 * (repararOrdenHistorial) con una base: abre la unidad de trabajo y mide R1 y R2 antes y después. No escribe nada por su
 * cuenta: toda escritura la hace la etapa, dentro de su unidad de trabajo (R6).
 *
 * Requiere el esquema al día (createLiveContainer o migrateDatabase lo dejan así, como en el arranque de la app).
 * Con `dryRun: true` no escribe datos; `antes` y `despues` son iguales.
 */

export interface OpcionesReparacionOrden {
  dryRun: boolean;
  /** Una organización. Sin valor, todas las de la base. */
  organizationId?: string;
}

export interface InformeReparacionOrden {
  dryRun: boolean;
  antes: InvariantesHistorial;
  reparacion: Array<RepararOrdenHistorialOutput & { organizationId: string }>;
  despues: InvariantesHistorial;
}

/**
 * Línea de registro de uso de la reparación de orden (excepción de emergencia de R6, ver la prueba de escrituras
 * externas). Es JSON de una línea para el log del operador: fecha, base, si se aplicó y el alcance. No contiene datos de
 * mensajes ni identificadores de chat.
 */
export function lineaAuditoriaReparacion(
  informe: Pick<InformeReparacionOrden, "dryRun" | "reparacion">,
  contexto: { fecha: Date; base: string; organizationId?: string },
): string {
  const suma = (campo: "mensajesRenumerados" | "occurredAtRellenados" | "lastSeqCorregidos" | "lastMessageAtCorregidos" | "fallidos") =>
    informe.reparacion.reduce((total, r) => total + r[campo], 0);
  return JSON.stringify({
    evento: "reparar-orden.uso",
    fecha: contexto.fecha.toISOString(),
    base: contexto.base,
    aplicado: !informe.dryRun,
    alcance: contexto.organizationId ? "una organización" : "todas las organizaciones",
    organizaciones: informe.reparacion.length,
    mensajesRenumerados: suma("mensajesRenumerados"),
    occurredAtRellenados: suma("occurredAtRellenados"),
    lastSeqCorregidos: suma("lastSeqCorregidos"),
    lastMessageAtCorregidos: suma("lastMessageAtCorregidos"),
    fallidos: suma("fallidos"),
  });
}

export async function repararOrdenHistorialEnBase(
  client: DbClient,
  opciones: OpcionesReparacionOrden,
): Promise<InformeReparacionOrden> {
  const organizaciones = opciones.organizationId ? [opciones.organizationId] : await listarOrganizaciones(client);
  const antes = await medirInvariantesHistorial(client.db);
  const uow = crearUnidadDeTrabajo(client);
  const reparacion: InformeReparacionOrden["reparacion"] = [];
  for (const organizationId of organizaciones) {
    const resultado = await repararOrdenHistorial({ organizationId, dryRun: opciones.dryRun }, { uow });
    if (!resultado.ok) throw new Error(`repararOrdenHistorial: ${resultado.error.code}`);
    reparacion.push({ organizationId, ...resultado.value });
  }
  const despues = opciones.dryRun ? antes : await medirInvariantesHistorial(client.db);
  return { dryRun: opciones.dryRun, antes, reparacion, despues };
}

async function listarOrganizaciones(client: DbClient): Promise<string[]> {
  // PGlite devuelve { rows }; postgres.js devuelve el array directamente (mismo criterio que auth-membership.ts).
  const res: unknown = await client.db.execute(sql`select id::text as id from organizations order by id`);
  const rows = (Array.isArray(res) ? res : (res as { rows: Array<{ id: string }> }).rows) as Array<{ id: string }>;
  return rows.map((r) => r.id);
}
