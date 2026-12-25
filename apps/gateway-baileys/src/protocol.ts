import { EventBatcher, type BatchItemResult } from "./history/batcher";
import { signGatewayRequest, GATEWAY_PATHS } from "@agency/channel-baileys-client";
import type {
  GatewayAckBody,
  GatewayCommand,
  GatewayHealthType,
} from "@agency/channel-baileys-client";
import { HISTORY_CHAT_STATE_BATCH_MAX } from "@agency/contracts";
import type {
  HistoryAnchor,
  HistoryAnchorsResponse,
  HistoryChatPinsResponse,
  HistoryChatPinsSnapshot,
  HistoryLidIdentitiesResponse,
  HistoryLidIdentitiesSnapshot,
  HistoryChatState,
  HistoryChatStateBatchItem,
  HistoryChatStateBatchResponse,
  HistoryChatStateRequest,
  HistoryChatStateResponse,
  HistoryEventV2,
  HistoryProgress,
  HistoryVerifyChat,
  HistoryVerifyResponse,
  HistoryWindowAnchor,
  HistoryWindowAnchorsResponse,
  InboundEventV1,
  MediaUploadComplete,
  MediaUploadPlan,
  MediaUploadPlanRequest,
} from "@agency/contracts";

/**
 * Rutas del núcleo usadas por el gateway. Todas van firmadas con HMAC-SHA256.
 *
 * Nota: hoy el núcleo recibe los eventos en `GATEWAY_PATHS.events` (/api/webhooks/baileys-gateway),
 * que es la ruta que verifica `authenticateGateway`. El plan la nombra /api/gateway/events; mientras
 * no se renombre en el núcleo, se usa la ruta real. Cambiar solo esta constante si se renombra.
 */
export const CORE_PATHS = {
  events: GATEWAY_PATHS.events,
  mediaPlan: "/api/gateway/media/plan",
  mediaComplete: "/api/gateway/media/complete",
  /** No está en el plan original: el núcleo debe exponerla para abortar multipart (ver reporte). */
  mediaAbort: "/api/gateway/media/abort",
  historyProgress: "/api/gateway/history/progress",
  /** Comprobación de solo lectura cola ↔ base (reconciliación). */
  historyVerify: "/api/gateway/history/verify",
  /** Anclas inferiores por chat (último mensaje con id de proveedor de la base). Solo lectura. Ver recuperacion.ts (U4). */
  historyAnchors: "/api/gateway/history/anclas",
  /** Anclas superiores de una ventana (recuperación manual de un rango de fechas). Solo lectura. Ver recuperacion-ventana.ts. */
  historyWindowAnchors: "/api/gateway/history/anclas-ventana",
  /** Estado de importación de uno o varios chats (complete / partial) identificados por JID; un lote o un solo chat. */
  historyChatState: "/api/gateway/history/chat-state",
  /** Lote de eventos de historial (HistoryEventV2). Ver apps/web/src/app/api/gateway/events. */
  historyEvents: "/api/gateway/events",
  /** Lote de estados de chat de WhatsApp (fijado, archivado, última actividad; H5). Ver apps/web/src/app/api/gateway/chat-states. */
  historyChatStates: "/api/gateway/chat-states",
  historyChatPins: "/api/gateway/chat-pins",
  /** Pares teléfono ↔ @lid del almacén de Baileys (sesión 3). Ver apps/web/src/app/api/gateway/lid-identities. */
  historyLidIdentities: "/api/gateway/lid-identities",
} as const;

/** Error HTTP del núcleo con el código de estado (para clasificar reintentos). */
export class CoreHttpError extends Error {
  constructor(
    readonly status: number,
    readonly method: string,
    readonly path: string,
  ) {
    super(`core ${method} ${path} -> ${status}`);
    this.name = "CoreHttpError";
  }
}

/** Fallo de infraestructura (red, socket de WhatsApp caído): se reintenta sin contar como fallo del elemento. */
export class InfraError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InfraError";
  }
}

/** Tamaño máximo de lote (el núcleo rechaza lotes mayores de 100) y espera máxima antes de enviar. */
export const HISTORY_BATCH_MAX = 100;
export const HISTORY_BATCH_FLUSH_MS = 250;
/** Tiempo máximo de una petición al núcleo (cabeceras y cuerpo). Al vencer es un InfraError: no gasta intentos. */
export const CORE_REQUEST_TIMEOUT_MS = 30_000;

/** Contrato que usa el servicio de historial; `CoreClient` lo implementa. Facilita los tests. */
/** Resultado de un estado de chat en el lote de `/api/gateway/chat-states` (mismo orden que el envío). */
export interface WaChatStateResult {
  chatJid: string;
  ok: boolean;
  aplicado?: boolean;
  code?: string;
}

export interface HistoryCore {
  postHistory(event: HistoryEventV2): Promise<void>;
  planMedia(request: MediaUploadPlanRequest): Promise<MediaUploadPlan>;
  completeMedia(body: MediaUploadComplete): Promise<void>;
  abortMedia(body: { objectKey: string; uploadId: string }): Promise<void>;
  postProgress(progress: HistoryProgress): Promise<{ control?: "pause" | "resume" | "retry_failed" | null } | undefined>;
  /** Comprobación de solo lectura de la base de la app para la reconciliación. Lanza si la base no responde. */
  verifyChats(chats: HistoryVerifyChat[]): Promise<HistoryVerifyResponse["results"]>;
  /** Anclas inferiores de la base por chat (último mensaje con id de proveedor). Solo lectura. Lanza si la base no responde. */
  listAnchors(): Promise<HistoryAnchor[]>;
  /**
   * Anclas superiores de una ventana por chat: el mensaje más antiguo de cada conversación con hora igual o posterior a
   * `desde` (ISO 8601). Solo lectura. Lanza si la base no responde.
   */
  listWindowAnchors(desde: string): Promise<HistoryWindowAnchor[]>;
  /**
   * Informa del estado de importación de uno o varios chats (un lote de hasta HISTORY_CHAT_STATE_BATCH_MAX). Devuelve un
   * resultado por chat, en el mismo orden. Lanza si la red o el núcleo fallan: el llamador reintenta el lote.
   */
  postChatStates(chats: HistoryChatStateRequest[]): Promise<HistoryChatStateBatchItem[]>;
  /**
   * Envía un lote de estados de chat (H5). Devuelve un resultado por estado: `aplicado: false` si el chat aún no tiene
   * conversación en el núcleo (el llamador lo guarda hasta que llegue su primer mensaje). Lanza si la red o el núcleo
   * fallan; el llamador lo reintenta.
   */
  postWaChatStates(states: HistoryChatState[]): Promise<WaChatStateResult[]>;
  /**
   * Lista COMPLETA de fijados del canal tras una instantánea completa (R3). Lanza si la red o el núcleo fallan; el
   * llamador reintenta la resincronización entera.
   */
  postWaPinsSnapshot(snapshot: HistoryChatPinsSnapshot): Promise<HistoryChatPinsResponse>;
  /**
   * Pares teléfono ↔ @lid del almacén de Baileys para chats con número (un lote de hasta HISTORY_LID_IDENTITIES_MAX).
   * Lanza si la red o el núcleo fallan; el llamador no reintenta dentro de la misma resincronización.
   */
  postLidIdentities(snapshot: HistoryLidIdentitiesSnapshot): Promise<HistoryLidIdentitiesResponse>;
}

/**
 * Cliente HTTP del gateway hacia el núcleo. Todas las peticiones van firmadas con HMAC-SHA256
 * (mismo contrato que verifica `authenticateGateway` en el núcleo).
 */
export class CoreClient implements HistoryCore {
  private readonly batcher = new EventBatcher<HistoryEventV2>((events) => this.postHistoryBatch(events), {
    maxBatch: HISTORY_BATCH_MAX,
    flushMs: HISTORY_BATCH_FLUSH_MS,
  });

  constructor(
    private readonly baseUrl: string,
    private readonly gatewayId: string,
    private readonly secret: string,
    private readonly requestTimeoutMs: number = CORE_REQUEST_TIMEOUT_MS,
  ) {}

  private signedHeaders(method: string, path: string, body: string): Record<string, string> {
    return signGatewayRequest({ secret: this.secret, gatewayId: this.gatewayId, method, path, body, timestampMs: Date.now() });
  }

  private async fetchJson<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
    const method = init.method ?? "GET";
    const bodyStr = init.body === undefined ? "" : JSON.stringify(init.body);
    // La firma cubre solo la ruta, sin query string (el núcleo verifica la ruta sin ?limit=...).
    const rutaFirmada = path.split("?")[0] ?? path;
    const headers: Record<string, string> = { "content-type": "application/json", ...this.signedHeaders(method, rutaFirmada, bodyStr) };
    let response: Response;
    try {
      // fetch rechaza cualquier body en GET/HEAD (incluso ""): solo se envía cuerpo si el método lo admite.
      const sinCuerpo = method === "GET" || method === "HEAD";
      // La señal cubre la respuesta y la lectura del cuerpo: una petición colgada nunca bloquea al llamante.
      const signal = AbortSignal.timeout(this.requestTimeoutMs);
      const opciones: NonNullable<Parameters<typeof fetch>[1]> = sinCuerpo ? { method, headers, signal } : { method, headers, body: bodyStr, signal };
      response = await fetch(`${this.baseUrl}${path}`, opciones);
    } catch (error) {
      throw this.errorDeRed(error, method, path);
    }
    if (!response.ok) throw new CoreHttpError(response.status, method, path);
    let text: string;
    try {
      text = await response.text();
    } catch (error) {
      throw this.errorDeRed(error, method, path);
    }
    if (text.length === 0) return undefined as unknown as T;
    return JSON.parse(text) as T;
  }

  /** Fallo de red o de tiempo límite: siempre InfraError (el elemento se reintenta sin gastar intento). */
  private errorDeRed(error: unknown, method: string, path: string): InfraError {
    if ((error as { name?: unknown } | null)?.name === "TimeoutError") {
      return new InfraError(`timeout de petición al núcleo tras ${this.requestTimeoutMs} ms: ${method} ${path}`);
    }
    return new InfraError(`red: ${method} ${path}: ${String(error)}`);
  }

  async claimCommands(limit = 10): Promise<GatewayCommand[]> {
    const { commands } = await this.fetchJson<{ commands: GatewayCommand[] }>(`${GATEWAY_PATHS.commands}?limit=${limit}`);
    return commands;
  }

  async ackCommand(id: string, result: GatewayAckBody["result"]): Promise<void> {
    const body: GatewayAckBody = { id, result };
    await this.fetchJson(GATEWAY_PATHS.acks, { method: "POST", body });
  }

  async postHealth(type: GatewayHealthType, detail: Record<string, unknown>): Promise<void> {
    const envelope = { kind: "health", health: { type, detail } };
    await this.fetchJson(CORE_PATHS.events, { method: "POST", body: envelope });
  }

  /** Mensaje entrante en tiempo real (InboundEventV1): dispara el flujo normal del núcleo. */
  async postInbound(event: InboundEventV1): Promise<void> {
    const envelope = { kind: "inbound", event };
    await this.fetchJson(CORE_PATHS.events, { method: "POST", body: envelope });
  }

  /** Mensaje de historial o realtime saliente (HistoryEventV2). El núcleo lo guarda sin efectos colaterales si es histórico. */
  async postHistory(event: HistoryEventV2): Promise<void> {
    return this.batcher.add(event);
  }

  /** Envía un lote a `/api/gateway/events`. Devuelve el resultado por evento, en el mismo orden. */
  private async postHistoryBatch(events: HistoryEventV2[]): Promise<BatchItemResult[]> {
    const body = { events };
    const response = await this.fetchJson<{ results: BatchItemResult[] }>(CORE_PATHS.historyEvents, { method: "POST", body });
    return response.results;
  }

  async planMedia(request: MediaUploadPlanRequest): Promise<MediaUploadPlan> {
    return this.fetchJson<MediaUploadPlan>(CORE_PATHS.mediaPlan, { method: "POST", body: request });
  }

  async completeMedia(body: MediaUploadComplete): Promise<void> {
    await this.fetchJson(CORE_PATHS.mediaComplete, { method: "POST", body });
  }

  async abortMedia(body: { objectKey: string; uploadId: string }): Promise<void> {
    await this.fetchJson(CORE_PATHS.mediaAbort, { method: "POST", body });
  }

  async postChatStates(chats: HistoryChatStateRequest[]): Promise<HistoryChatStateBatchItem[]> {
    if (chats.length === 0) return [];
    if (chats.length > HISTORY_CHAT_STATE_BATCH_MAX) throw new InfraError(`estado de chats: lote de ${chats.length} (máximo ${HISTORY_CHAT_STATE_BATCH_MAX})`);
    if (chats.length === 1) {
      // Un solo chat va con el formato de siempre: lo entiende también un núcleo que aún no acepta lotes.
      const [chat] = chats as [HistoryChatStateRequest];
      const respuesta = await this.fetchJson<HistoryChatStateResponse | undefined>(CORE_PATHS.historyChatState, { method: "POST", body: chat });
      // Sin cuerpo se toma por aplicado (como antes): solo un `updated: false` explícito cuenta como sin conversación.
      const motivo = respuesta?.motivo;
      return [{ chatJid: chat.chatJid, updated: respuesta?.updated !== false, ...(motivo ? { motivo } : {}) }];
    }
    const respuesta = await this.fetchJson<HistoryChatStateBatchResponse>(CORE_PATHS.historyChatState, { method: "POST", body: { chats } });
    if (!respuesta || !Array.isArray(respuesta.results) || respuesta.results.length !== chats.length) {
      throw new InfraError("estado de chats: respuesta sin un resultado por chat");
    }
    // Los resultados se emparejan con los chats por posición: un orden distinto los asociaría a otro chat. Se trata como
    // fallo de infraestructura: el lote se restaura y se reintenta.
    if (respuesta.results.some((resultado, i) => resultado.chatJid !== chats[i]!.chatJid)) {
      throw new InfraError("estado de chats: un resultado no corresponde al chat enviado en su posición");
    }
    return respuesta.results;
  }

  async postWaChatStates(states: HistoryChatState[]): Promise<WaChatStateResult[]> {
    const respuesta = await this.fetchJson<{ results?: WaChatStateResult[] } | undefined>(CORE_PATHS.historyChatStates, {
      method: "POST",
      body: { states },
    });
    if (!respuesta || !Array.isArray(respuesta.results)) throw new InfraError("estados de chat: respuesta sin resultados");
    return respuesta.results;
  }

  async postWaPinsSnapshot(snapshot: HistoryChatPinsSnapshot): Promise<HistoryChatPinsResponse> {
    const respuesta = await this.fetchJson<HistoryChatPinsResponse | undefined>(CORE_PATHS.historyChatPins, {
      method: "POST",
      body: snapshot,
    });
    if (!respuesta || typeof respuesta.desfijados !== "number") throw new InfraError("fijados: respuesta sin desfijados");
    return respuesta;
  }

  async postLidIdentities(snapshot: HistoryLidIdentitiesSnapshot): Promise<HistoryLidIdentitiesResponse> {
    const respuesta = await this.fetchJson<HistoryLidIdentitiesResponse | undefined>(CORE_PATHS.historyLidIdentities, {
      method: "POST",
      body: snapshot,
    });
    if (!respuesta || typeof respuesta.aplicados !== "number") throw new InfraError("identidades LID: respuesta sin aplicados");
    return respuesta;
  }

  async verifyChats(chats: HistoryVerifyChat[]): Promise<HistoryVerifyResponse["results"]> {
    const response = await this.fetchJson<HistoryVerifyResponse>(CORE_PATHS.historyVerify, { method: "POST", body: { chats } });
    if (!response || !Array.isArray(response.results)) throw new InfraError("verificación: respuesta sin resultados");
    return response.results;
  }

  async listAnchors(): Promise<HistoryAnchor[]> {
    const response = await this.fetchJson<HistoryAnchorsResponse>(CORE_PATHS.historyAnchors);
    if (!response || !Array.isArray(response.anclas)) throw new InfraError("anclas: respuesta sin lista");
    return response.anclas;
  }

  async listWindowAnchors(desde: string): Promise<HistoryWindowAnchor[]> {
    const response = await this.fetchJson<HistoryWindowAnchorsResponse>(`${CORE_PATHS.historyWindowAnchors}?desde=${encodeURIComponent(desde)}`);
    if (!response || !Array.isArray(response.anclas)) throw new InfraError("anclas-ventana: respuesta sin lista");
    return response.anclas;
  }

  async postProgress(
    progress: HistoryProgress,
  ): Promise<{ control?: "pause" | "resume" | "retry_failed" | null } | undefined> {
    // La respuesta trae la orden de control pendiente (pausar, reanudar, reintentar) que pulsó el usuario.
    return this.fetchJson(CORE_PATHS.historyProgress, { method: "POST", body: progress });
  }
}
