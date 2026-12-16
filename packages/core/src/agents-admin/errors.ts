/**
 * Códigos estables de la administración de agentes. La CLI y la UI los traducen a mensajes;
 * no se cambian sin actualizar esas capas.
 */
export const AGENTES_ADMIN_CODIGOS = [
  "AGENTE_NO_ENCONTRADO",
  "AGENTE_DUPLICADO",
  "AGENTE_INVALIDO",
  "AGENTE_ID_NO_COINCIDE",
  "HERRAMIENTA_INEXISTENTE",
  "HERRAMIENTA_INACTIVA",
  "HERRAMIENTA_NO_SOLO_LECTURA",
  "FUENTE_NO_ENCONTRADA",
  "FUENTE_INVALIDA",
  "FUENTE_DESCUBRIMIENTO_FALLIDO",
  "FUENTE_BD_NO_SOLO_LECTURA",
  "FUENTE_BD_NO_VERIFICADA",
  "FLUJO_NO_ENCONTRADO",
  "FLUJO_DUPLICADO",
  "FLUJO_ID_NO_COINCIDE",
  "FLUJO_DEFINICION_INVALIDA",
  "FLUJO_INVALIDO",
  "VERSION_NO_PUBLICADA",
  "CONFIGURACION_INVALIDA",
  "CONFIGURACION_CON_ERRORES",
  "APLICACION_FALLIDA",
] as const;
export type AgentesAdminCodigo = (typeof AGENTES_ADMIN_CODIGOS)[number];

/**
 * Error de la capa de aplicación de agentes. `detalles` lleva datos estructurados para la CLI
 * (por ejemplo, la lista de problemas del validador de flujos o el plan con errores).
 */
export class AgentesAdminError extends Error {
  readonly codigo: AgentesAdminCodigo;
  readonly detalles: unknown;

  constructor(codigo: AgentesAdminCodigo, mensaje: string, detalles?: unknown) {
    super(mensaje);
    this.name = "AgentesAdminError";
    this.codigo = codigo;
    this.detalles = detalles;
  }
}

/** Problema concreto encontrado al comprobar una publicación o un plan. */
export interface ProblemaAgentes {
  codigo: AgentesAdminCodigo;
  mensaje: string;
  detalles?: unknown;
}

/**
 * Lanza el primer problema, con todos en `detalles`. Convención: en los errores con varios
 * problemas, `detalles` es siempre `ProblemaAgentes[]`, para que la CLI los liste igual.
 */
export function lanzarProblemas(problemas: ProblemaAgentes[]): void {
  const primero = problemas[0];
  if (!primero) return;
  const mensaje = problemas.length === 1 ? primero.mensaje : `${primero.mensaje} (y ${problemas.length - 1} más)`;
  throw new AgentesAdminError(primero.codigo, mensaje, problemas);
}
