/**
 * Orden cronológico de los mensajes de una conversación (R2, D111). Función pura: no toca repositorios.
 *
 * Clave de orden: el instante del mensaje (`occurredAt`, o `createdAt` si no lo tiene) y, a igual instante, el
 * `providerMessageId` y el `id` interno como últimos desempates. El `seq` de un mensaje es su posición 1..N en esa
 * clave. Lo usan tres sitios, así que la regla vive aquí una sola vez:
 *   - la ingesta de historial (coloca cada mensaje en su posición, use-cases/history.ts);
 *   - el cierre de lote (reorderConversationHistory);
 *   - la etapa de reparación (use-cases/reparacion-orden.ts).
 *
 * La hora del último mensaje (`last_message_at`) se define también aquí: es el máximo instante contable, con la misma
 * regla que la base (packages/db/src/ultimo-mensaje.ts). Un instante fuera de [2001, 2100) no cuenta.
 */

/** 1.000.000.000 s en ms: 2001-09-09T01:46:40Z. Mismo rango que MARCA_MIN de packages/db. */
export const MARCA_MIN_MS = 1_000_000_000_000;
/** 4.102.444.800 s en ms: 2100-01-01T00:00:00Z, exclusiva. Mismo rango que MARCA_MAX_EXCLUSIVA de packages/db. */
export const MARCA_MAX_EXCLUSIVA_MS = 4_102_444_800_000;

/** Estados de reserva: no cuentan para la hora del último mensaje (ver messageCanTransition en domain.ts). */
const ESTADOS_DE_RESERVA: ReadonlySet<string> = new Set(["draft", "queued", "sending", "canceled"]);

/** Lo mínimo de un mensaje para ordenarlo. */
export interface MensajeOrdenable {
  id: string;
  occurredAt?: Date | null | undefined;
  createdAt: Date;
  providerMessageId: string | null;
}

/** Lo mínimo de un mensaje para calcular la hora del último mensaje contable. */
export interface MensajeContable extends MensajeOrdenable {
  origin?: "history" | "realtime";
  status: string;
  /** Tipo de contenido. Un aviso de sistema (`system`) no cuenta como último mensaje (H1). Ausente = no es aviso. */
  contentType?: string;
}

/** Instante de orden de un mensaje: `occurredAt` si lo tiene; si no, `createdAt`. */
export function instanteDeOrden(m: Pick<MensajeOrdenable, "occurredAt" | "createdAt">): Date {
  return m.occurredAt ?? m.createdAt;
}

/**
 * Hora del mensaje en WhatsApp a partir del payload guardado de un evento entrante (`inbound_events.payload_raw`, con
 * `occurredAt` ISO). Null si no hay una fecha válida dentro del rango de marcas. Nunca devuelve la hora de recepción:
 * si no hay marca, quien llama decide (D69).
 */
export function marcaDeEventoGuardado(payload: unknown): Date | null {
  if (typeof payload !== "object" || payload === null) return null;
  const texto = (payload as { occurredAt?: unknown }).occurredAt;
  if (typeof texto !== "string") return null;
  const ms = Date.parse(texto);
  if (!Number.isFinite(ms) || ms < MARCA_MIN_MS || ms >= MARCA_MAX_EXCLUSIVA_MS) return null;
  return new Date(ms);
}

/** Orden de código de dos textos (orden de code points, igual que la comparación de bytes UTF-8). */
export function compararTexto(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Comparador de la clave de orden: instante, luego providerMessageId (null cuenta como ""), luego id. Total y determinista. */
export function compararOrden(a: MensajeOrdenable, b: MensajeOrdenable): number {
  return (
    instanteDeOrden(a).getTime() - instanteDeOrden(b).getTime() ||
    compararTexto(a.providerMessageId ?? "", b.providerMessageId ?? "") ||
    compararTexto(a.id, b.id)
  );
}

/** Copia ordenada por la clave de orden. No modifica la entrada. */
export function ordenarMensajes<T extends MensajeOrdenable>(messages: readonly T[]): T[] {
  return [...messages].sort(compararOrden);
}

/** Asigna seq 1..N a los mensajes en orden cronológico. Devuelve todas las asignaciones, también las que no cambian. */
export function asignarSeqsCronologicos(messages: readonly MensajeOrdenable[]): Array<{ id: string; seq: number }> {
  return ordenarMensajes(messages).map((m, index) => ({ id: m.id, seq: index + 1 }));
}

/**
 * Hora del último mensaje contable: el máximo de los instantes que cuentan. En historial cuenta `occurredAt`; en
 * tiempo real, `occurredAt` o, si no lo tiene, `createdAt`. Los estados de reserva no cuentan, los avisos de sistema
 * (`system`, H1) tampoco, y un instante fuera de rango no cuenta. Null si ningún mensaje cuenta.
 */
export function ultimoInstanteContable(messages: readonly MensajeContable[]): Date | null {
  let maximo: number | null = null;
  for (const m of messages) {
    if (ESTADOS_DE_RESERVA.has(m.status)) continue;
    if (m.contentType === "system") continue;
    const instante = m.origin === "history" ? (m.occurredAt ?? null) : (m.occurredAt ?? m.createdAt);
    if (!instante) continue;
    const ms = instante.getTime();
    if (ms < MARCA_MIN_MS || ms >= MARCA_MAX_EXCLUSIVA_MS) continue;
    if (maximo === null || ms > maximo) maximo = ms;
  }
  return maximo === null ? null : new Date(maximo);
}

/** Resultado de planificar la reparación de un chat: qué hay que escribir, y nada más. */
export interface PlanOrdenChat {
  /** Mensajes cuyo seq actual no coincide con su posición cronológica. Vacío si el orden ya es correcto. */
  reasignaciones: Array<{ id: string; seq: number }>;
  /** lastSeq que debería tener la conversación: el número de mensajes. */
  lastSeqEsperado: number;
  /** Hora del último mensaje que debería tener la conversación (null si no tiene ninguno). */
  lastMessageAtEsperada: Date | null;
  /** true si la conversación no tiene el lastSeq esperado. */
  lastSeqCambia: boolean;
  /** true si la hora del último mensaje guardada difiere de la esperada (comparación en ms). */
  lastMessageAtCambia: boolean;
}

/**
 * Planifica la reparación de un chat. Función pura: compara lo que hay con lo que debería haber y no escribe. Un chat
 * ya correcto da `reasignaciones` vacío, `lastSeqCambia` y `lastMessageAtCambia` en false: reejecutarlo no cambia nada.
 */
export function planificarOrdenChat(
  messages: readonly (MensajeContable & { seq: number })[],
  actual: { lastSeq: number; lastMessageAt: Date | null },
): PlanOrdenChat {
  const asignadas = asignarSeqsCronologicos(messages);
  const seqActual = new Map(messages.map((m) => [m.id, m.seq]));
  const reasignaciones = asignadas.filter((a) => seqActual.get(a.id) !== a.seq);
  const lastSeqEsperado = messages.length;
  const lastMessageAtEsperada = ultimoInstanteContable(messages);
  const ahora = actual.lastMessageAt?.getTime() ?? null;
  const esperado = lastMessageAtEsperada?.getTime() ?? null;
  return {
    reasignaciones,
    lastSeqEsperado,
    lastMessageAtEsperada,
    lastSeqCambia: actual.lastSeq !== lastSeqEsperado,
    lastMessageAtCambia: ahora !== esperado,
  };
}

/**
 * Posición de un mensaje nuevo entre los que ya están en el chat. Dado el mensaje y los que lo siguen en la clave de
 * orden (ya filtrados a los posteriores), devuelve los seq que ocupa el grupo y la reasignación completa.
 *
 * El grupo es el mensaje nuevo más los posteriores. Sus seq se reparten en orden cronológico entre los que ya tenían
 * (los posteriores) y el que se reservó al final (`seqReservado`). Así el conjunto de seq del grupo no cambia y no
 * choca con nadie fuera del grupo: la numeración sigue consecutiva si ya lo era.
 */
export function colocarEnOrden(
  nuevo: MensajeOrdenable & { seq: number },
  posteriores: readonly (MensajeOrdenable & { seq: number })[],
): Array<{ id: string; seq: number }> {
  const siguientes = posteriores.filter((m) => m.id !== nuevo.id && compararOrden(m, nuevo) > 0);
  if (siguientes.length === 0) return [];
  const valores = [...siguientes.map((m) => m.seq), nuevo.seq].sort((a, b) => a - b);
  return ordenarMensajes([nuevo, ...siguientes]).map((m, i) => ({ id: m.id, seq: valores[i]! }));
}
