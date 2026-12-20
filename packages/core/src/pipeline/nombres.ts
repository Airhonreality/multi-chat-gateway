import { esNombreReal } from "../identity";

/**
 * Etapa de nombres del pipeline (D2, DP2, C5). Es una función de conjunto e idempotente: el nombre de un
 * identificador canónico es la mejor de sus observaciones reales. Un provisional nunca gana ni sustituye a un real
 * (I-N1), y sin ningún real el resultado es null: la vista muestra el número (I-N2).
 *
 * Prioridad (DP2): agenda (3) > nombre de chat (2) > pushName (1). Dentro del mismo rango gana la observación con la
 * marca de evento más reciente. En empate de rango y marca gana el texto mayor en orden de código (el diseño no fija el
 * sentido del desempate; se fija aquí y queda registrado en el informe de la unidad).
 *
 * El rango y la marca se guardan con cada nombre real (unidad 2b). Un nombre heredado sin rango cuenta como 0 y pierde
 * contra cualquier real con rango.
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
  /** Fuente del nombre. Fija el rango salvo que `rango` diga otra cosa. */
  fuente: FuenteNombre;
  /** Marca del evento, en ms desde la época. Solo se compara: la unidad es la misma en todas las observaciones. */
  marca: number;
  /**
   * Rango explícito. Lo usa quien lee un nombre ya guardado: un heredado sin rango llega con `null` (cuenta como 0).
   * Sin este campo, el rango es el de la fuente (RANGO_FUENTE).
   */
  rango?: number | null;
}

/** Nombre tal como se guarda: texto con su rango y su marca. Null en rango o marca = heredado (cuenta como 0). */
export interface NombreGuardado {
  texto: string;
  rango: number | null;
  marca: number | null;
}

export interface NombreResuelto {
  texto: string;
  fuente: FuenteNombre;
  marca: number;
  rango: number;
}

/** Observación ya validada como nombre real, con el texto recortado. */
type ObservacionReal = NombreResuelto;

function rangoDe(observacion: ObservacionNombre): number {
  return observacion.rango !== undefined ? (observacion.rango ?? 0) : RANGO_FUENTE[observacion.fuente];
}

/**
 * Orden de código de dos textos: el de sus bytes UTF-8, que coincide con el orden de los code points. Es el mismo orden
 * que COLLATE "C" en la base y que la comparación de bytes de SQLite, así que el desempate no depende del motor.
 */
export function compararTextoCodigo(a: string, b: string): number {
  return Buffer.compare(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));
}

/** Forma mínima que compara la regla: texto ya recortado, rango y marca (sin rango ni marca = 0). */
interface Comparable {
  texto: string;
  rango: number;
  marca: number;
}

/** Mayor que cero si `a` gana a `b` (rango, luego marca, luego texto). Dos nombres iguales dan cero. */
function comparar(a: Comparable, b: Comparable): number {
  if (a.rango !== b.rango) return a.rango - b.rango;
  if (a.marca !== b.marca) return a.marca - b.marca;
  return compararTextoCodigo(a.texto, b.texto);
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
    const candidata: ObservacionReal = { texto, fuente: observacion.fuente, marca: observacion.marca, rango: rangoDe(observacion) };
    if (ganadora === null || comparar(candidata, ganadora) > 0) ganadora = candidata;
  }
  return ganadora;
}

/**
 * Regla de sustitución entre un candidato y el nombre guardado (DP2). Devuelve true si el candidato debe quedar.
 * - Un candidato que no es nombre real nunca gana.
 * - Sin nombre guardado, o con uno provisional, gana cualquier real.
 * - Con nombre real guardado: gana el de rango mayor; con el mismo rango, la marca más reciente; con la misma marca,
 *   el texto mayor en orden de código. Un nombre no se sustituye por sí mismo (idempotente).
 * La base aplica la misma regla dentro de ON CONFLICT (packages/db, sqlGanaNombre). Tests: nombres-etapa.test.ts.
 */
export function ganaNombre(candidato: NombreGuardado, actual: NombreGuardado | null | undefined): boolean {
  const texto = candidato.texto.trim();
  if (!esNombreReal(texto)) return false;
  if (!actual || !esNombreReal(actual.texto)) return true;
  const guardadoComparable: Comparable = { texto: actual.texto.trim(), rango: actual.rango ?? 0, marca: actual.marca ?? 0 };
  const candidatoComparable: Comparable = { texto, rango: candidato.rango ?? 0, marca: candidato.marca ?? 0 };
  return comparar(candidatoComparable, guardadoComparable) > 0;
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
