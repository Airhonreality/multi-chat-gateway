import type { HistoryImportStateValue } from "@agency/db";
import type {
  HistoryAnchor,
  HistoryChatState,
  HistoryControlCommand,
  HistoryEventV2,
  HistoryProgress,
  HistoryVerifyChat,
  HistoryVerifyResult,
  HistoryWindowAnchor,
  MediaUploadAbort,
  MediaUploadComplete,
  MediaUploadPlan,
  MediaUploadPlanRequest,
} from "@agency/contracts";

/**
 * Puertos de historial que consumen las rutas de apps/web. El contenedor (LiveContainer de
 * packages/db o el de packages/mock) debe exponer un objeto `history` con esta forma; mientras no
 * exista, las rutas responden 501 `HISTORY_NOT_WIRED`. El cableado con los casos de uso de
 * packages/core y con el adaptador de medios (packages/media-storage) lo hace la integración.
 *
 * Todas las operaciones reciben `organizationId` (de la sesión o del gateway autenticado) y deben
 * filtrar por él en el núcleo. Los métodos lanzan excepciones ante fallos de infraestructura; los
 * rechazos de negocio se devuelven como resultado.
 */

export type HistoryIngestResult =
  /**
   * `skipped` indica que el evento se aceptó sin crear nada: `estado` (un estado de WhatsApp) o `aviso_sin_conversacion`
   * (un aviso de sistema de un chat sin conversación, H1).
   */
  | { ok: true; duplicate: boolean; skipped?: "estado" | "aviso_sin_conversacion"; conversationId?: string }
  /** `code` es un código de UseCaseError de core (INVALID_INPUT, SCOPE_MISMATCH, ...). */
  | { ok: false; code: string };

/** Resultado de un estado de chat: `aplicado: false` si el chat aún no tiene conversación (no es error). */
export type HistoryChatStateResult =
  | { ok: true; aplicado: boolean }
  | { ok: false; code: string };

export interface HistoryPorts {
  /** Caso de uso `planMediaUpload`. Sin `alreadyStored`, devuelve URLs firmadas o `mode: "local"`. */
  planMediaUpload(input: {
    organizationId: string;
    channelId: string;
    request: MediaUploadPlanRequest;
  }): Promise<MediaUploadPlan>;

  /** Caso de uso `abortMediaUpload`: cancela un multipart abierto al fallar el gateway. */
  abortMediaUpload(input: {
    organizationId: string;
    channelId: string;
    request: MediaUploadAbort;
  }): Promise<void>;

  /** Caso de uso `completeMediaUpload`: cierra el multipart con los etag de las partes. */
  completeMediaUpload(input: {
    organizationId: string;
    channelId: string;
    request: MediaUploadComplete;
  }): Promise<void>;

  /** Caso de uso `ingestHistoryEvent`. Idempotente por (canal, providerMessageId). */
  ingestHistoryEvent(input: {
    organizationId: string;
    channelId: string;
    event: HistoryEventV2;
  }): Promise<HistoryIngestResult>;

  /**
   * Caso de uso `registrarEstadoChat` (H5): fijado, archivado y última actividad de WhatsApp de un chat. Un chat sin
   * conversación se acepta con `aplicado: false` (no es error). Actualización parcial.
   */
  registrarEstadoChat(input: {
    organizationId: string;
    channelId: string;
    state: HistoryChatState;
  }): Promise<HistoryChatStateResult>;

  /**
   * Caso de uso `reconciliarFijados` (R3): con la lista completa de fijados del canal tras una instantánea completa,
   * desfija las conversaciones que no están en ella. Devuelve cuántas se desfijaron.
   */
  reconciliarFijados(input: {
    organizationId: string;
    channelId: string;
    chatJids: readonly string[];
  }): Promise<{ ok: true; desfijados: number } | { ok: false; code: string }>;

  /**
   * Caso de uso `registrarIdentidadesLid` (sesión 3): pares teléfono ↔ @lid del almacén de Baileys. Guarda el @lid como
   * identidad del contacto de la conversación de ese número en el canal. Sin conversación no crea nada. Devuelve cuántos
   * pares llegaron a una conversación.
   */
  registrarIdentidadesLid(input: {
    organizationId: string;
    channelId: string;
    mapeos: readonly { telefono: string; lid: string }[];
  }): Promise<{ ok: true; aplicados: number } | { ok: false; code: string }>;

  /**
   * Estado de importación (`historyState`) de varios chats del gateway, en una sola transacción. Devuelve `updated` por
   * chat, en el mismo orden: false si el chat aún no tiene conversación en el canal (no es un error).
   */
  setChatStates(input: {
    organizationId: string;
    channelId: string;
    states: ReadonlyArray<{ chatJid: string; state: HistoryImportStateValue }>;
  }): Promise<Array<{ chatJid: string; updated: boolean }>>;

  /**
   * Cierre de un lote de historial (etapa g, D97): reordena cada conversación que tocó el lote, una vez por chat.
   * Idempotente: repetirlo con el mismo lote no cambia nada. Un chat que falla no impide cerrar el resto.
   */
  cerrarLoteHistorial(input: { organizationId: string; conversationIds: readonly string[] }): Promise<void>;

  /**
   * Comprobación de que la base está abierta (una consulta trivial). Falso si está cerrada (apagado) o caída: la ruta de
   * lotes responde 503 antes de ingerir (D102). No se clasifica el error por su texto.
   */
  baseDisponible(): Promise<boolean>;

  /**
   * Registra el progreso que envía el gateway. Devuelve la orden de control pendiente (pausa,
   * reanudación o reintento) para que el gateway la aplique; `null` si no hay ninguna.
   */
  reportProgress(input: {
    organizationId: string;
    channelId: string;
    progress: HistoryProgress;
  }): Promise<{ pendingControl: HistoryControlCommand["action"] | null }>;

  /**
   * Comprobación de solo lectura para la reconciliación del gateway: por chat, si existe la conversación,
   * cuántos mensajes tiene y si están sus dos anclas. No modifica nada.
   */
  verifyChats(input: {
    organizationId: string;
    channelId: string;
    chats: HistoryVerifyChat[];
  }): Promise<HistoryVerifyResult[]>;

  /**
   * Ancla inferior por chat del canal (D115): el último mensaje con id de WhatsApp de cada conversación. Solo lectura.
   * El gateway la usa para resincronizar cada chat tras un apagón.
   */
  listLastAnchors(input: { organizationId: string; channelId: string }): Promise<HistoryAnchor[]>;

  /**
   * Ancla superior por chat de una recuperación de ventana (disparador manual del gateway): por conversación, el mensaje
   * más antiguo con id de WhatsApp y hora igual o posterior a `desde`. Solo lectura.
   */
  listWindowAnchors(input: { organizationId: string; channelId: string; desde: Date }): Promise<HistoryWindowAnchor[]>;

  /** Progreso agregado para la UI. `channelId` null = todos los canales de la organización. */
  progress(input: { organizationId: string; channelId: string | null }): Promise<HistoryProgress>;

  /**
   * Encola una orden de control para el gateway y devuelve el progreso resultante. `pendiente` es true si el
   * gateway no ha reportado en los últimos minutos: la orden se aplicará cuando vuelva a conectarse.
   */
  control(input: {
    organizationId: string;
    channelId: string | null;
    command: HistoryControlCommand;
  }): Promise<HistoryProgress & { pendiente: boolean }>;

  /** Almacenamiento de medios (puerto `MediaStorage`, docs/08 §3.4). */
  storage: {
    exists(objectKey: string): Promise<boolean>;
    /** URL de lectura de vida corta. En `fs` es una ruta de `/api/media-local` firmada. */
    readUrl(objectKey: string, ttlSeconds: number): Promise<string>;
  };

  /**
   * Solo adaptador `fs`: escritura y lectura de bytes para `/api/media-local`. La integración lo
   * conecta a `writeLocal` / lectura del adaptador de packages/media-storage. Ausente = 501.
   */
  localMedia?: {
    write(objectKey: string, bytes: Uint8Array, mimeType: string): Promise<void>;
    read(objectKey: string): Promise<{ bytes: Uint8Array; mimeType: string } | null>;
  };
}

/** Obtiene los puertos de historial del contenedor, o `null` si aún no están cableados. */
export function historyPortsOf(container: object): HistoryPorts | null {
  const candidate = (container as { history?: HistoryPorts }).history;
  return candidate ?? null;
}
