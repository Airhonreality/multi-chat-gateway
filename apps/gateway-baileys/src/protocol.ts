import { EventBatcher, type BatchItemResult } from "./history/batcher";
import { signGatewayRequest, GATEWAY_PATHS } from "@agency/channel-baileys-client";
import type {
  GatewayAckBody,
  GatewayCommand,
  GatewayHealthType,
} from "@agency/channel-baileys-client";
import type {
  HistoryEventV2,
  HistoryProgress,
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
  /** Lote de eventos de historial (HistoryEventV2). Ver apps/web/src/app/api/gateway/events. */
  historyEvents: "/api/gateway/events",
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

/** Contrato que usa el servicio de historial; `CoreClient` lo implementa. Facilita los tests. */
export interface HistoryCore {
  postHistory(event: HistoryEventV2): Promise<void>;
  planMedia(request: MediaUploadPlanRequest): Promise<MediaUploadPlan>;
  completeMedia(body: MediaUploadComplete): Promise<void>;
  abortMedia(body: { objectKey: string; uploadId: string }): Promise<void>;
  postProgress(progress: HistoryProgress): Promise<void>;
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
  ) {}

  private signedHeaders(method: string, path: string, body: string): Record<string, string> {
    return signGatewayRequest({ secret: this.secret, gatewayId: this.gatewayId, method, path, body, timestampMs: Date.now() });
  }

  private async fetchJson<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
    const method = init.method ?? "GET";
    const bodyStr = init.body === undefined ? "" : JSON.stringify(init.body);
    const headers: Record<string, string> = { "content-type": "application/json", ...this.signedHeaders(method, path, bodyStr) };
    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}${path}`, { method, headers, body: bodyStr });
    } catch (error) {
      throw new InfraError(`red: ${method} ${path}: ${String(error)}`);
    }
    if (!response.ok) throw new CoreHttpError(response.status, method, path);
    const text = await response.text();
    if (text.length === 0) return undefined as unknown as T;
    return JSON.parse(text) as T;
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

  async postProgress(progress: HistoryProgress): Promise<void> {
    await this.fetchJson(CORE_PATHS.historyProgress, { method: "POST", body: progress });
  }
}
