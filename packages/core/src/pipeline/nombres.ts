import { esNombreReal } from "../identity";

/**
 * Etapa de nombres del pipeline (D2, DP2, C5). Es una función de conjunto e idempotente: el nombre de un
 * identificador canónico es la mejor de sus observaciones reales. Un provisional nunca gana ni sustituye a un real
 * (I-N1), y sin ningún real el resultado es null: la vista muestra el número (I-N2).
 *
 * Prioridad (DP2): agenda (3) > nombre de chat (2) > pushName (1). Dentro del mismo rango gana la observación con la
 * marca de evento más reciente. En empate de rango y marca gana el texto mayor en orden lexicográfico (el diseño no
 * fija el sentido del desempate; se fija aquí y queda registrado en el informe de la unidad).
 */

/** Fuente de una observación de nombre. */
export type FuenteNombre = "agenda" | "chat" | "pushName";

/** Rango de cada fuente (DP2). Un rango mayor gana siempre, con independencia de la marca. */
export const RANGO_FUENTE: Readonly<Record<FuenteNombre, number>> = { agenda: 3, chat: 2, pushName: 1 };

export interface ObservacionNombre {
  /** Identificador canónico al que se refiere la observación (salida de la etapa de identidad). */
  id: string;
  /** Texto tal como llegó del evento; puede ser provisional. */
  texto: string | null | undefined;
  fuente: FuenteNombre;
  /** Marca del evento. Solo se compara: la unidad es la misma en todas las observaciones. */
  marca: number;
}

export interface NombreResuelto {
  texto: string;
  fuente: FuenteNombre;
  marca: number;
}

/** Observación ya validada como nombre real, con el texto recortado. */
type ObservacionReal = NombreResuelto;

/** Mayor que cero si `a` gana a `b`. Dos observaciones reales iguales en los tres campos dan cero. */
function comparar(a: ObservacionReal, b: ObservacionReal): number {
  const rango = RANGO_FUENTE[a.fuente] - RANGO_FUENTE[b.fuente];
  if (rango !== 0) return rango;
  if (a.marca !== b.marca) return a.marca - b.marca;
  return a.texto < b.texto ? -1 : a.texto > b.texto ? 1 : 0;
}

/**
 * Nombre que gana entre las observaciones de UN identificador. Ignora todo lo que no es nombre real, así que un
 * provisional no compite nunca. Devuelve null si ninguna observación es nombre real.
 */
export function resolverNombre(observaciones: readonly ObservacionNombre[]): NombreResuelto | null {
  let ganadora: ObservacionReal | null = null;
  for (const observacion of observaciones) {
    const texto = (observacion.texto ?? "").trim();
    if (!esNombreReal(texto)) continue;
    const candidata: ObservacionReal = { texto, fuente: observacion.fuente, marca: observacion.marca };
    if (ganadora === null || comparar(candidata, ganadora) > 0) ganadora = candidata;
  }
  return ganadora;
}

/**
 * Etapa completa: agrupa las observaciones por identificador canónico y resuelve el nombre de cada uno. Un
 * identificador sin ninguna observación real queda con null (se muestra su número, I-N2).
 */
export function etapaNombres(observaciones: readonly ObservacionNombre[]): Map<string, NombreResuelto | null> {
  const porId = new Map<string, ObservacionNombre[]>();
  for (const observacion of observaciones) {
    const grupo = porId.get(observacion.id);
    if (grupo) grupo.push(observacion);
    else porId.set(observacion.id, [observacion]);
  }
  const resultado = new Map<string, NombreResuelto | null>();
  for (const [id, grupo] of porId) resultado.set(id, resolverNombre(grupo));
  return resultado;
}
