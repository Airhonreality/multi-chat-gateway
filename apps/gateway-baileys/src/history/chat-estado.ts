import type { HistoryChatState } from "@agency/contracts";

/*
 * Estado de los chats de WhatsApp (H5): fijado, archivado y hora de su última actividad. Se lee de Baileys (lista de
 * chats de `messaging-history.set`, `chats.upsert` y `chats.update`) y se envía al núcleo como HistoryChatState.
 *
 * Unidades: la hora de actividad (`conversationTimestamp`) viene en segundos (marca de mensaje de WhatsApp). La marca de
 * fijado (`pinned`) puede venir en milisegundos (la del SyncAction de app state) o en segundos: se normaliza a ms. Un
 * valor menor que 1e12 son segundos (1e12 ms = 2001; 1e12 s = año 33658).
 *
 * Ausencia de campos: en `chats.upsert`/`chats.update` un campo ausente es "sin cambio". En una lista completa de
 * historial (`completo`), WhatsApp solo informa de los chats fijados o archivados: un fijado o archivado ausente es "no".
 */

/** Un chat tal como llega de Baileys. Los campos desconocidos son `unknown`: se validan al leerlos. */
export interface ChatBaileys {
  id?: string | null;
  pinned?: unknown;
  archived?: unknown;
  conversationTimestamp?: unknown;
}

/** Estado conocido de un chat, en ms. Las claves ausentes no cambian lo guardado. */
export interface EstadoChatWa {
  chatJid: string;
  pinnedAt?: number | null;
  archived?: boolean;
  waConversationAt?: number | null;
}

/** Número de un valor de Baileys: un number o un Long (con toNumber). Null si no lo es. */
export function numeroDeBaileys(valor: unknown): number | null {
  if (typeof valor === "number") return Number.isFinite(valor) ? valor : null;
  if (valor !== null && typeof valor === "object" && typeof (valor as { toNumber?: unknown }).toNumber === "function") {
    const n = (valor as { toNumber: () => number }).toNumber();
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/** Rango de fechas que el núcleo acepta (2001-09-09 a 2100-01-01), en ms. */
const MS_MINIMO = 1_000_000_000_000;
const MS_MAXIMO_EXCLUSIVO = 4_102_444_800_000;

/** Marca de WhatsApp en ms, o `undefined` si no es una fecha válida. Un valor menor que 1e12 son segundos. */
export function marcaEnMs(valor: unknown): number | undefined {
  const n = numeroDeBaileys(valor);
  if (n === null || n <= 0) return undefined;
  const ms = n < 1e12 ? n * 1000 : n;
  return ms >= MS_MINIMO && ms < MS_MAXIMO_EXCLUSIVO ? ms : undefined;
}

/**
 * Estado de un chat. Devuelve null si WhatsApp no informa de nada en este chat. `pinned` null o 0 es "desfijado"; una
 * marca inválida no cambia nada (queda como desconocida, no como desfijado).
 */
export function estadoDeChat(chat: ChatBaileys, completo: boolean): EstadoChatWa | null {
  if (typeof chat.id !== "string" || chat.id.length === 0) return null;
  const estado: EstadoChatWa = { chatJid: chat.id };

  if (chat.pinned === null || chat.pinned === 0) {
    estado.pinnedAt = null;
  } else if (chat.pinned !== undefined) {
    const marca = marcaEnMs(chat.pinned);
    if (marca !== undefined) estado.pinnedAt = marca;
  } else if (completo) {
    estado.pinnedAt = null;
  }

  if (typeof chat.archived === "boolean") {
    estado.archived = chat.archived;
  } else if (completo) {
    estado.archived = false;
  }

  const actividad = marcaEnMs(chat.conversationTimestamp);
  if (actividad !== undefined) estado.waConversationAt = actividad;

  return Object.keys(estado).length > 1 ? estado : null;
}

/** Forma del contrato HistoryChatState (packages/contracts) de un estado pendiente. */
export function comoContratoEstado(
  estado: EstadoChatWa,
  contexto: { organizationId: string; channelId: string },
): HistoryChatState {
  return {
    schemaVersion: 1,
    organizationId: contexto.organizationId,
    channelId: contexto.channelId,
    provider: "baileys-gateway",
    chatJid: estado.chatJid,
    ...(estado.pinnedAt !== undefined ? { pinnedAt: estado.pinnedAt === null ? null : new Date(estado.pinnedAt).toISOString() } : {}),
    ...(estado.archived !== undefined ? { archived: estado.archived } : {}),
    ...(estado.waConversationAt !== undefined
      ? { waConversationAt: estado.waConversationAt === null ? null : new Date(estado.waConversationAt).toISOString() }
      : {}),
  };
}

/**
 * Cola de estados pendientes de envío, por chat. Fusiona por campo (lo más reciente gana) y no envía nada por sí misma:
 * `take` saca un lote y `restore` devuelve los que fallaron sin pisar lo que llegó después.
 */
export class EstadosDeChatPendientes {
  private readonly porChat = new Map<string, Omit<EstadoChatWa, "chatJid">>();

  get size(): number {
    return this.porChat.size;
  }

  add(estados: readonly EstadoChatWa[]): void {
    for (const estado of estados) {
      const { chatJid, ...campos } = estado;
      this.porChat.set(chatJid, { ...this.porChat.get(chatJid), ...campos });
    }
  }

  /** Saca hasta `max` estados (los más antiguos en la cola). */
  take(max: number): EstadoChatWa[] {
    const lote: EstadoChatWa[] = [];
    for (const [chatJid, campos] of this.porChat) {
      if (lote.length >= max) break;
      lote.push({ chatJid, ...campos });
      this.porChat.delete(chatJid);
    }
    return lote;
  }

  /** Copia de los estados pendientes (sin sacarlos de la cola): para guardarlos y sobrevivir a un reinicio. */
  snapshot(): EstadoChatWa[] {
    return [...this.porChat].map(([chatJid, campos]) => ({ chatJid, ...campos }));
  }

  /** Devuelve estados que no se pudieron enviar. Un campo que llegó después gana sobre el devuelto. */
  restore(estados: readonly EstadoChatWa[]): void {
    for (const estado of estados) {
      const { chatJid, ...campos } = estado;
      const nuevos = this.porChat.get(chatJid);
      this.porChat.set(chatJid, { ...campos, ...nuevos });
    }
  }
}
