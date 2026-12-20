/**
 * Emparejamiento de respuestas de historial bajo demanda (D38). Una petición del pipeline P = (C, t_a, k_a, n) solo se
 * empareja con un bloque ON_DEMAND B que cumpla a la vez:
 *   1. B es del chat C: todos sus mensajes pertenecen a C, por su JID o por su alias (p. ej. el número de un @lid);
 *   2. B contiene al menos un mensaje de C con marca < t_a (mensajes anteriores al ancla);
 *   3. la marca máxima de los mensajes de C en B es <= t_a (ningún mensaje posterior al ancla);
 *   4. B no está emparejado con otra petición: cada bloque responde a una sola.
 * Los mensajes sin marca válida no cuentan para 2 ni para 3. Un bloque vacío no se empareja: la respuesta vacía la
 * decide el fin de historial (D3), no el emparejamiento. k_a y n son parámetros de la petición que estas reglas no usan.
 *
 * La función es pura: no toca red ni base, no modifica sus argumentos y asigna en el orden de captura (seq) de los
 * bloques, así que el resultado no depende del orden de llegada de las respuestas.
 */

/** Un mensaje del bloque: sus identificadores de chat (JID y alias) y su marca en segundos, o null si no tiene hora válida. */
export interface MensajeDeBloque {
  readonly jids: readonly string[];
  readonly segundos: number | null;
}

/** Bloque ON_DEMAND: `id` es su seq en la captura (o el id de sesión en vivo); `mensajes`, en orden de captura. */
export interface BloqueOnDemand {
  readonly id: string;
  readonly mensajes: readonly MensajeDeBloque[];
}

/** Petición del pipeline: `chats` son los identificadores equivalentes del chat C; `tAncla`, la marca del ancla en segundos. */
export interface PeticionHistorial {
  readonly chats: readonly string[];
  readonly tAncla: number;
}

export type ResultadoEmparejamiento = { readonly tipo: "emparejada"; readonly bloque: string } | { readonly tipo: "sin_bloque_on_demand" };

/**
 * Empareja cada petición, en su orden, con el primer bloque sin usar que la cumple. Devuelve un resultado por petición,
 * en el mismo orden. Un bloque que no cumple ninguna petición deja la petición sin bloque (sin_bloque_on_demand).
 */
export function emparejarPeticiones(peticiones: readonly PeticionHistorial[], bloques: readonly BloqueOnDemand[]): ResultadoEmparejamiento[] {
  const usados = new Set<string>();
  return peticiones.map((peticion): ResultadoEmparejamiento => {
    const elegido = bloques.find((bloque) => !usados.has(bloque.id) && cumple(peticion, bloque));
    if (elegido === undefined) return { tipo: "sin_bloque_on_demand" };
    usados.add(elegido.id);
    return { tipo: "emparejada", bloque: elegido.id };
  });
}

/** Reglas 1 a 3 de D38 para un bloque concreto (la regla 4 la aplica emparejarPeticiones). */
function cumple(peticion: PeticionHistorial, bloque: BloqueOnDemand): boolean {
  if (bloque.mensajes.length === 0) return false;
  if (!bloque.mensajes.every((mensaje) => mensaje.jids.some((jid) => peticion.chats.includes(jid)))) return false;
  const marcas = bloque.mensajes.flatMap((mensaje) => (mensaje.segundos === null ? [] : [mensaje.segundos]));
  return marcas.some((marca) => marca < peticion.tAncla) && marcas.every((marca) => marca <= peticion.tAncla);
}
