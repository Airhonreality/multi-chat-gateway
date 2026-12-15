/*
 * Estado de los formularios de /agentes. Fuera de actions.ts: un archivo "use server" solo exporta
 * funciones asíncronas.
 */

export interface AccionEstado {
  ok: boolean;
  error?: string;
  detail?: string;
}

export const ESTADO_INICIAL_ACCION: AccionEstado = { ok: false };
