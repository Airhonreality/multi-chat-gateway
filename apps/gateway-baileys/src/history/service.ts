import { BufferJSON, type WAMessage, type WAMessageKey } from "@whiskeysockets/baileys";
import type { Logger } from "pino";
import type {
  HistoryContent,
  HistoryControlCommand,
  HistoryEventV2,
  HistoryImportState,
  HistoryMedia,
  HistoryProgress,
} from "@agency/contracts";
import type { HistoryConfig } from "../config";
import { CoreHttpError, InfraError, type HistoryCore } from "../protocol";
import { SYNC_TYPE_ON_DEMAND, whatsappStatusOf, type HistoryBatch } from "../socket";
import { mapWAMessage, messageSeconds, type MapContext } from "./mapper";
import { RateGuard } from "./rate-guard";
import { sha256Hex, uploadMedia, type ObjectUploader } from "./media";
import { HistoryStore, type ChatKind, type QueueItem, type QueueKind } from "./store";

/**
 * Servicio de historial del gateway (plan §3.1, §5, §6, §13.4). Es el único camino de historial:
 *
 *   - Captura: `messaging-history.set` (sincronización y ON_DEMAND) y mensajes realtime que no son
 *     texto entrante (salientes y medios) se convierten a HistoryEventV2 y se encolan en SQLite.
 *   - Lanes: un worker por tipo de elemento con su concurrencia (mensajes 1, medios N, backfill N_chats).
 *   - Backfill: por chat, encadena fetchMessageHistory con el cursor del mensaje más antiguo hasta
 *     agotar el historial, un límite configurado o un error definitivo.
 *   - Medios: descarga, reenvío de placeholder si expiró, sha256, subida al almacenamiento, evento.
 *   - Ritmo y pausa: pausa automática ante desconexiones repetidas o 429/403 de WhatsApp; pausa manual
 *     desde el control local. La pausa se persiste en la base y se reanuda solo con orden explícita.
 *   - Progreso: se publica al núcleo cada `progressIntervalMs` y, con retraso corto, tras cada cambio.
 *
 * El realtime de texto entrante no pasa por aquí: sigue yendo como InboundEventV1 (ver reporte).
 */

/** Dependencia de red del servicio. Lo implementa BaileysClient; en tests, un mock. */
export interface HistoryNetwork {
  readonly isConnected: boolean;
  fetchOlder(key: WAMessageKey, oldestTsMs: number, count: number): Promise<string>;
  downloadMedia(message: WAMessage): Promise<Buffer>;
  requestPlaceholderResend(key: WAMessageKey): Promise<void>;
}

export interface HistoryServiceDeps {
  store: HistoryStore;
  core: HistoryCore;
  net: HistoryNetwork;
  uploader: ObjectUploader;
  config: HistoryConfig;
  organizationId: string;
  channelId: string;
  logger: Logger;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
  progressIntervalMs?: number;
  /** Silencio tras el último lote de sincronización antes de arrancar el backfill si WhatsApp no marcó isLatest. */
  syncIdleMs?: number;
}

export interface PauseState {
  paused: boolean;
  reason: string | null;
  /** true si la pausa la puso el gateway (señal de límite), false si la pidió el operador. */
  auto: boolean;
}

/** Progreso del contrato más los datos de pausa (solo en el control local, no en el contrato). */
export type HistoryStatus = HistoryProgress & PauseState;

type Lane = readonly QueueKind[];
type Outcome = "processed" | "idle" | "infra";

interface MessagePayload {
  event: HistoryEventV2;
}

interface MediaPayload {
  event: HistoryEventV2;
  /** WAMessage completo serializado con BufferJSON (hace falta para descargar el medio). */
  rawJson: string;
}

interface BackfillPayload {
  chatJid: string;
}

/** Códigos de núcleo que son de infraestructura (se reintenta sin penalizar el elemento). */
function isInfraStatus(status: number): boolean {
  return status >= 500 || status === 429 || status === 401 || status === 403;
}

/** Códigos HTTP de WhatsApp que indican que el medio ya no está disponible (no es un fallo de red). */
const MEDIA_EXPIRED_STATUSES = new Set([403, 404, 410]);

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function withMediaPatch(event: HistoryEventV2, patch: Partial<HistoryMedia>): HistoryEventV2 {
  if (event.content.type !== "media") throw new Error("el evento no contiene medio");
  const content: HistoryContent = { type: "media", media: { ...event.content.media, ...patch } };
  return { ...event, content };
}

const DEFAULT_PROGRESS_INTERVAL_MS = 15_000;
const DEFAULT_SYNC_IDLE_MS = 30_000;
const EARLY_ON_DEMAND_TTL_MS = 10 * 60_000;

export class HistoryService {
  private readonly store: HistoryStore;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly random: () => number;
  private readonly rateGuard: RateGuard;
  private readonly progressIntervalMs: number;
  private readonly syncIdleMs: number;

  private running = false;
  private pause: PauseState;
  private readonly laneLoops: Promise<void>[] = [];
  private readonly onDemandWaiters = new Map<string, { resolve: (messages: WAMessage[]) => void; timer: ReturnType<typeof setTimeout> }>();
  private readonly earlyOnDemand = new Map<string, { messages: WAMessage[]; at: number }>();
  private readonly resendWaiters = new Map<string, (message: WAMessage) => void>();
  private progressTimer: ReturnType<typeof setInterval> | null = null;
  private pushDebounce: ReturnType<typeof setTimeout> | null = null;
  private syncIdleTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly deps: HistoryServiceDeps) {
    this.store = deps.store;
    this.now = deps.now ?? (() => Date.now());
    this.sleep = deps.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.random = deps.random ?? Math.random;
    this.progressIntervalMs = deps.progressIntervalMs ?? DEFAULT_PROGRESS_INTERVAL_MS;
    this.syncIdleMs = deps.syncIdleMs ?? DEFAULT_SYNC_IDLE_MS;
    this.rateGuard = new RateGuard({
      disconnectLimit: deps.config.disconnectLimit,
      windowMs: deps.config.disconnectWindowMs,
      now: this.now,
    });
    this.pause = this.readPauseState();
  }

  /* ------------------------------------------------------------------ */
  /*  Ciclo de vida                                                      */
  /* ------------------------------------------------------------------ */

  start(): void {
    if (this.running) return;
    this.running = true;
    const recovered = this.store.recoverRunning(this.now());
    if (recovered > 0) this.deps.logger.info({ recovered }, "history.recovered_running");

    if (this.deps.config.enabled) {
      if (this.store.getMeta("sync_complete") === "1") this.enqueueBackfillForPending();
      this.startLanes();
    } else {
      this.deps.logger.info("history.disabled");
    }

    this.progressTimer = setInterval(() => void this.pushProgress(), this.progressIntervalMs);
    this.progressTimer.unref?.();
  }

  stop(): void {
    this.running = false;
    if (this.progressTimer) clearInterval(this.progressTimer);
    if (this.pushDebounce) clearTimeout(this.pushDebounce);
    if (this.syncIdleTimer) clearTimeout(this.syncIdleTimer);
    for (const waiter of this.onDemandWaiters.values()) clearTimeout(waiter.timer);
    this.onDemandWaiters.clear();
    this.progressTimer = null;
    this.pushDebounce = null;
    this.syncIdleTimer = null;
  }

  private startLanes(): void {
    const { chatConcurrency, mediaConcurrency } = this.deps.config;
    const lanes: Array<{ kinds: Lane; count: number; name: string }> = [
      { kinds: ["message"], count: 1, name: "mensajes" },
      { kinds: ["media"], count: mediaConcurrency, name: "medios" },
      { kinds: ["backfill_chat"], count: chatConcurrency, name: "backfill" },
    ];
    for (const lane of lanes) {
      for (let i = 1; i <= lane.count; i += 1) {
        this.laneLoops.push(this.laneLoop(lane.kinds, `${lane.name}-${i}`));
      }
    }
  }

  private async laneLoop(kinds: Lane, name: string): Promise<void> {
    let infraStreak = 0;
    while (this.running) {
      if (this.pause.paused) {
        await this.sleep(1_000);
        continue;
      }
      let outcome: Outcome;
      try {
        outcome = await this.processOne(kinds);
      } catch (error) {
        // Un fallo inesperado (p. ej. base cerrada al apagar) no debe tumbar el proceso.
        this.deps.logger.error({ lane: name, error: errorMessage(error) }, "history.lane_error");
        outcome = "infra";
      }
      if (outcome === "infra") {
        infraStreak += 1;
        this.deps.logger.warn({ lane: name, streak: infraStreak }, "history.lane_backoff");
        await this.sleep(this.backoffFor(infraStreak));
      } else {
        infraStreak = 0;
        if (outcome === "idle") await this.sleep(1_000);
      }
    }
  }

  /* ------------------------------------------------------------------ */
  /*  Captura                                                            */
  /* ------------------------------------------------------------------ */

  /** Lote de `messaging-history.set`. */
  captureSync(batch: HistoryBatch): void {
    const isOnDemand = batch.syncType === SYNC_TYPE_ON_DEMAND;
    if (!this.deps.config.enabled && !isOnDemand) return;
    if (this.store.getMeta("sync_started") === null) this.store.setMeta("sync_started", String(this.now()));

    for (const chat of batch.chats) {
      const kind = chat.id.endsWith("@g.us") ? "group" : "individual";
      this.store.ensureChat(chat.id, kind, chat.name ?? null);
    }
    for (const message of batch.messages) {
      this.enqueueMessage(message, "history");
      this.deliverResend(message);
    }

    if (isOnDemand) {
      // Los mensajes ya están encolados; ahora se despierta el backfill que esperaba esta respuesta.
      if (batch.peerDataRequestSessionId) this.answerOnDemand(batch.peerDataRequestSessionId, batch.messages);
    } else if (batch.isLatest) {
      this.markSyncComplete();
    } else {
      this.scheduleSyncIdle();
    }
    this.schedulePush();
  }

  /** Mensaje en tiempo real que no es texto entrante (salientes y medios). */
  captureRealtime(message: WAMessage): void {
    this.deliverResend(message);
    this.enqueueMessage(message, "realtime");
  }

  /** Desconexión transitoria (no por cierre de sesión). Puede disparar la pausa automática. */
  noteDisconnect(): void {
    const reason = this.rateGuard.recordDisconnect();
    if (reason && this.deps.config.enabled && !this.pause.paused) {
      this.autoPause(`Pausa automática: ${reason}`);
    }
  }

  /**
   * Mapea y encola un mensaje. La clave natural es (chat, id, variante): encolar dos veces lo mismo
   * no crea otro elemento. Devuelve true si el elemento es nuevo.
   */
  private enqueueMessage(message: WAMessage, origin: "history" | "realtime"): boolean {
    const ctx: MapContext = {
      organizationId: this.deps.organizationId,
      channelId: this.deps.channelId,
      origin,
      chatName: (jid) => this.store.getChat(jid)?.displayName ?? null,
      maxMediaBytes: this.deps.config.maxMediaBytes,
    };
    const result = mapWAMessage(message, ctx);
    if (result.status === "skipped") return false;

    const { event, variant, needsMedia } = result;
    const jid = event.chatJid;
    this.store.ensureChat(jid, event.chatKind as ChatKind, event.chatDisplayName);

    const seconds = messageSeconds(message);
    if (variant === "msg" && seconds > 0) {
      // Solo mensajes con timestamp válido mueven el cursor de backfill.
      const key = message.key;
      const keyJson = JSON.stringify({
        remoteJid: key.remoteJid,
        fromMe: key.fromMe ?? false,
        id: key.id,
        participant: key.participant ?? undefined,
      });
      this.store.advanceCursor(jid, keyJson, seconds);
      this.enqueueBackfillIfPending(jid);
    }

    const naturalKey = `${jid}|${event.providerMessageId}|${variant}`;
    const now = this.now();
    const inserted = needsMedia
      ? this.store.enqueue("media", naturalKey, { event, rawJson: JSON.stringify(message, BufferJSON.replacer) } satisfies MediaPayload, now)
      : this.store.enqueue("message", naturalKey, { event } satisfies MessagePayload, now);
    if (inserted && variant === "msg") this.store.addChatImported(jid, 1);
    return inserted;
  }

  /* ------------------------------------------------------------------ */
  /*  Sincronización y backfill                                          */
  /* ------------------------------------------------------------------ */

  private scheduleSyncIdle(): void {
    if (this.syncIdleTimer) clearTimeout(this.syncIdleTimer);
    this.syncIdleTimer = setTimeout(() => {
      this.syncIdleTimer = null;
      this.markSyncComplete();
    }, this.syncIdleMs);
    this.syncIdleTimer.unref?.();
  }

  private markSyncComplete(): void {
    if (this.syncIdleTimer) {
      clearTimeout(this.syncIdleTimer);
      this.syncIdleTimer = null;
    }
    if (this.store.getMeta("sync_complete") !== "1") {
      this.store.setMeta("sync_complete", "1");
      this.deps.logger.info("history.sync_complete");
    }
    this.enqueueBackfillForPending();
  }

  /** Encola el backfill de todos los chats pendientes (idempotente por clave natural). */
  private enqueueBackfillForPending(): void {
    for (const chat of this.store.chatsInState("pending")) {
      if (chat.oldestKey === null) {
        // Sin mensajes conocidos no hay cursor: no hay nada que pedir.
        this.store.setChatState(chat.jid, "complete");
        continue;
      }
      this.store.enqueue("backfill_chat", `backfill|${chat.jid}`, { chatJid: chat.jid } satisfies BackfillPayload, this.now());
    }
  }

  private enqueueBackfillIfPending(jid: string): void {
    if (this.store.getMeta("sync_complete") !== "1") return;
    const chat = this.store.getChat(jid);
    if (chat && chat.state === "pending" && chat.oldestKey !== null) {
      this.store.enqueue("backfill_chat", `backfill|${jid}`, { chatJid: jid } satisfies BackfillPayload, this.now());
    }
  }

  /**
   * Un paso de backfill de un chat: pide un bloque anterior al cursor, espera su respuesta ON_DEMAND
   * (ya encolada por captureSync) y decide si queda más historial.
   */
  private async backfillStep(item: QueueItem): Promise<void> {
    const { chatJid } = JSON.parse(item.payload) as BackfillPayload;
    const store = this.store;
    const chat = store.getChat(chatJid);
    if (!chat || chat.state === "complete") {
      store.complete(item.id);
      return;
    }
    const limit = this.deps.config.maxMessagesPerChat;
    if (limit > 0 && chat.messagesImported >= limit) {
      store.setChatState(chatJid, "partial");
      store.complete(item.id);
      this.schedulePush();
      return;
    }
    if (chat.oldestKey === null || chat.oldestTs === null) {
      store.setChatState(chatJid, "complete");
      store.complete(item.id);
      return;
    }

    const before = chat.oldestKey;
    const key = JSON.parse(chat.oldestKey) as WAMessageKey;
    let sessionId: string;
    try {
      sessionId = await this.deps.net.fetchOlder(key, chat.oldestTs * 1000, this.deps.config.blockSize);
    } catch (error) {
      const reason = this.rateGuard.recordWhatsAppStatus(whatsappStatusOf(error));
      if (reason) {
        this.autoPause(`Pausa automática: ${reason}`);
        throw new InfraError(reason);
      }
      throw error;
    }

    const messages = await this.awaitOnDemand(sessionId);
    const own = messages.filter((m) => m.key.remoteJid === chatJid);
    const after = store.getChat(chatJid);
    if (own.length === 0 || after === null || after.oldestKey === before) {
      store.setChatState(chatJid, "complete");
      store.complete(item.id);
      this.deps.logger.info({ chatJid }, "history.chat_complete");
      this.schedulePush();
      return;
    }

    store.setChatState(chatJid, "importing");
    store.requeue(item.id, this.now() + this.pauseDelay());
    this.schedulePush();
  }

  private awaitOnDemand(sessionId: string): Promise<WAMessage[]> {
    const early = this.earlyOnDemand.get(sessionId);
    if (early) {
      this.earlyOnDemand.delete(sessionId);
      return Promise.resolve(early.messages);
    }
    return new Promise<WAMessage[]>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.onDemandWaiters.delete(sessionId);
        reject(new Error("timeout esperando la respuesta de historial bajo demanda"));
      }, this.deps.config.responseTimeoutMs);
      this.onDemandWaiters.set(sessionId, {
        resolve: (messages) => {
          clearTimeout(timer);
          resolve(messages);
        },
        timer,
      });
    });
  }

  private answerOnDemand(sessionId: string, messages: WAMessage[]): void {
    const waiter = this.onDemandWaiters.get(sessionId);
    if (waiter) {
      this.onDemandWaiters.delete(sessionId);
      waiter.resolve(messages);
      return;
    }
    // La respuesta llegó antes de que el backfill registrara su espera.
    const now = this.now();
    for (const [id, entry] of this.earlyOnDemand) {
      if (now - entry.at > EARLY_ON_DEMAND_TTL_MS) this.earlyOnDemand.delete(id);
    }
    this.earlyOnDemand.set(sessionId, { messages, at: now });
  }

  /* ------------------------------------------------------------------ */
  /*  Medios                                                             */
  /* ------------------------------------------------------------------ */

  private async mediaStep(item: QueueItem): Promise<void> {
    const payload = JSON.parse(item.payload) as MediaPayload;
    const raw = JSON.parse(payload.rawJson, BufferJSON.reviver) as WAMessage;
    const store = this.store;

    let bytes: Buffer | null = null;
    let unavailableReason: string | null = null;
    try {
      bytes = await this.deps.net.downloadMedia(raw);
    } catch (error) {
      if (!this.deps.net.isConnected) throw new InfraError("socket_no_conectado");
      const status = whatsappStatusOf(error);
      // Errores sin código HTTP son de red: se reintentan en lugar de dar el medio por perdido.
      if (status === undefined || !MEDIA_EXPIRED_STATUSES.has(status)) throw error;

      const resent = await this.requestResend(raw);
      if (resent) {
        try {
          bytes = await this.deps.net.downloadMedia(resent);
        } catch (retryError) {
          if (!this.deps.net.isConnected) throw new InfraError("socket_no_conectado");
          this.deps.logger.warn({ id: raw.key.id, error: errorMessage(retryError) }, "history.media_unavailable_after_resend");
        }
      }
      if (bytes === null) unavailableReason = resent ? "expirado_en_whatsapp" : "telefono_sin_medio";
    }

    if (bytes !== null && bytes.length > this.deps.config.maxMediaBytes) {
      bytes = null;
      unavailableReason = "demasiado_grande";
    }

    if (bytes === null) {
      await this.deps.core.postHistory(withMediaPatch(payload.event, { unavailableReason: unavailableReason ?? "no_disponible" }));
      store.complete(item.id);
      store.increment("media_unavailable");
      store.increment("messages_imported");
      return;
    }

    const sha256 = sha256Hex(bytes);
    const mimeType = payload.event.content.type === "media" ? payload.event.content.media.mimeType : "application/octet-stream";
    const upload = await uploadMedia(
      { core: this.deps.core, uploader: this.deps.uploader, sleep: this.sleep, partRetries: 3, retryBaseMs: 1_000 },
      { bytes, sha256, mimeType },
    );
    const event = withMediaPatch(payload.event, { sha256, objectKey: upload.objectKey, fileSize: bytes.length, unavailableReason: null });
    await this.deps.core.postHistory(event);
    store.complete(item.id);
    store.increment("messages_imported");
    if (upload.uploaded) store.increment("media_uploaded");
  }

  /** Pide el reenvío del mensaje al teléfono y espera la versión completa (o null si no llega a tiempo). */
  private async requestResend(raw: WAMessage): Promise<WAMessage | null> {
    const id = raw.key.id;
    if (!id) return null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const answer = new Promise<WAMessage | null>((resolve) => {
      timer = setTimeout(() => {
        this.resendWaiters.delete(id);
        resolve(null);
      }, this.deps.config.responseTimeoutMs);
      this.resendWaiters.set(id, (message) => {
        clearTimeout(timer);
        this.resendWaiters.delete(id);
        resolve(message);
      });
    });
    try {
      await this.deps.net.requestPlaceholderResend(raw.key);
    } catch (error) {
      clearTimeout(timer);
      this.resendWaiters.delete(id);
      throw error;
    }
    return answer;
  }

  private deliverResend(message: WAMessage): void {
    const id = message.key.id;
    if (!id) return;
    const waiter = this.resendWaiters.get(id);
    if (waiter) waiter(message);
  }

  /* ------------------------------------------------------------------ */
  /*  Cola: despacho, reintentos y errores                               */
  /* ------------------------------------------------------------------ */

  /** Reclama y procesa un elemento de los tipos indicados. Usado por los lanes y por los tests. */
  async processOne(kinds: Lane): Promise<Outcome> {
    const item = this.store.claim(kinds, this.now());
    if (!item) return "idle";
    try {
      switch (item.kind) {
        case "message": {
          const payload = JSON.parse(item.payload) as MessagePayload;
          await this.deps.core.postHistory(payload.event);
          this.store.complete(item.id);
          this.store.increment("messages_imported");
          break;
        }
        case "media":
          await this.mediaStep(item);
          break;
        case "backfill_chat":
          await this.backfillStep(item);
          break;
      }
      this.schedulePush();
      return "processed";
    } catch (error) {
      return this.handleFailure(item, error);
    }
  }

  /** Procesa todo lo vencido sin esperas (para tests). Se detiene ante un fallo de infraestructura. */
  async drain(): Promise<void> {
    const kinds: Lane[] = [["message"], ["media"], ["backfill_chat"]];
    let progressed = true;
    while (progressed) {
      progressed = false;
      for (const lane of kinds) {
        const outcome = await this.processOne(lane);
        if (outcome === "infra") return;
        if (outcome === "processed") progressed = true;
      }
    }
  }

  private handleFailure(item: QueueItem, error: unknown): Outcome {
    const message = errorMessage(error);
    const now = this.now();
    const infra =
      error instanceof InfraError || (error instanceof CoreHttpError && isInfraStatus(error.status));
    if (infra) {
      // Fallo del entorno (red, socket, núcleo caído): el elemento no gasta intento.
      this.store.release(item.id, now + this.backoffFor(1), message);
      this.deps.logger.warn({ kind: item.kind, id: item.id, error: message }, "history.infra_retry");
      return "infra";
    }

    if (item.attempts >= this.deps.config.maxAttempts) {
      this.store.dead(item.id, message);
      if (item.kind === "backfill_chat") {
        const { chatJid } = JSON.parse(item.payload) as BackfillPayload;
        this.store.setChatState(chatJid, "partial");
      }
      this.deps.logger.error({ kind: item.kind, id: item.id, attempts: item.attempts, error: message }, "history.dead");
    } else {
      this.store.retryLater(item.id, now + this.backoffFor(item.attempts), message);
      this.deps.logger.warn({ kind: item.kind, id: item.id, attempt: item.attempts, error: message }, "history.retry");
    }
    this.schedulePush();
    return "processed";
  }

  /** Backoff exponencial con jitter ±20 %. `attempt` empieza en 1. */
  backoffFor(attempt: number): number {
    const { backoffBaseMs, backoffMaxMs } = this.deps.config;
    const raw = Math.min(backoffBaseMs * 2 ** Math.max(attempt - 1, 0), backoffMaxMs);
    return Math.round(raw * (0.8 + 0.4 * this.random()));
  }

  /** Pausa aleatoria entre bloques de backfill, en [pauseMinMs, pauseMaxMs]. */
  pauseDelay(): number {
    const { pauseMinMs, pauseMaxMs } = this.deps.config;
    return Math.round(pauseMinMs + (pauseMaxMs - pauseMinMs) * this.random());
  }

  /* ------------------------------------------------------------------ */
  /*  Pausa, control y progreso                                          */
  /* ------------------------------------------------------------------ */

  private readPauseState(): PauseState {
    const raw = this.store.getMeta("pause");
    if (raw === null) return { paused: false, reason: null, auto: false };
    try {
      const parsed = JSON.parse(raw) as Partial<PauseState>;
      return { paused: parsed.paused === true, reason: parsed.reason ?? null, auto: parsed.auto === true };
    } catch {
      return { paused: false, reason: null, auto: false };
    }
  }

  private setPause(next: PauseState): void {
    this.pause = next;
    this.store.setMeta("pause", JSON.stringify(next));
    this.schedulePush();
  }

  private autoPause(reason: string): void {
    this.deps.logger.warn({ reason }, "history.auto_paused");
    this.setPause({ paused: true, reason, auto: true });
  }

  async control(command: HistoryControlCommand): Promise<void> {
    switch (command.action) {
      case "pause":
        this.setPause({ paused: true, reason: null, auto: false });
        break;
      case "resume":
        this.setPause({ paused: false, reason: null, auto: false });
        break;
      case "retry_failed":
        this.store.retryDead(this.now());
        this.store.reopenPartialChats();
        break;
    }
    this.deps.logger.info({ action: command.action }, "history.control");
    this.schedulePush();
  }

  progress(): HistoryProgress {
    const queue = this.store.queueCounts();
    const chats = this.store.chatCounts();
    const started = this.store.getMeta("sync_started") !== null;
    const syncComplete = this.store.getMeta("sync_complete") === "1";
    const queueActive = queue.pending + queue.running;

    let state: HistoryImportState;
    if (this.pause.paused) state = "paused";
    else if (!started || !this.deps.config.enabled) state = "pending";
    else if (!syncComplete || queueActive > 0 || chats.importing > 0) state = "importing";
    else if (chats.partial > 0) state = "partial";
    else if (queue.dead > 0) state = "failed";
    else state = "complete";

    return {
      state,
      messagesImported: this.store.counter("messages_imported"),
      mediaUploaded: this.store.counter("media_uploaded"),
      mediaUnavailable: this.store.counter("media_unavailable"),
      chatsTotal: chats.total,
      chatsComplete: chats.complete,
      queuePending: queueActive,
      queueDead: queue.dead,
      updatedAt: new Date(this.now()).toISOString(),
    };
  }

  /** Estado completo para el control local (contrato + pausa). */
  status(): HistoryStatus {
    return { ...this.progress(), ...this.pause };
  }

  async pushProgress(): Promise<void> {
    try {
      await this.deps.core.postProgress(this.progress());
    } catch (error) {
      this.deps.logger.warn({ error: errorMessage(error) }, "history.progress_post_failed");
    }
  }

  /** Publicación de progreso con retraso corto para agrupar cambios seguidos. */
  private schedulePush(): void {
    if (!this.running || this.pushDebounce) return;
    this.pushDebounce = setTimeout(() => {
      this.pushDebounce = null;
      void this.pushProgress();
    }, 2_000);
    this.pushDebounce.unref?.();
  }
}
