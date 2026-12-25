import pino from "pino";
import { vi, type Mock } from "vitest";

/** Mock permisivo: los tipos exactos los fija la interfaz que implementa. */
type M = Mock<(...args: any[]) => any>;
import type { WAMessage, WAMessageKey } from "@whiskeysockets/baileys";
import type { HistoryConfig } from "../src/config";
import type { HistoryCore } from "../src/protocol";
import type { HistoryNetwork } from "../src/history/service";
import { HistoryService } from "../src/history/service";
import type { ObjectUploader } from "../src/history/media";
import { HistoryStore } from "../src/history/store";
import type { HistoryAnchor, HistoryChatState, HistoryChatStateRequest, HistoryEventV2, HistoryProgress, HistoryWindowAnchor } from "@agency/contracts";

export const ORG = "11111111-1111-4111-8111-111111111111";
export const CHANNEL = "22222222-2222-4222-8222-222222222222";
export const GROUP = "120363000000000000@g.us";
export const CONTACT = "5215512345678@s.whatsapp.net";

/** Configuración de pruebas: sin pausas ni backoff real, para que drain() procese todo de inmediato. */
export const TEST_CONFIG: HistoryConfig = {
  enabled: true,
  chatConcurrency: 1,
  mediaConcurrency: 3,
  blockSize: 50,
  pauseMinMs: 0,
  pauseMaxMs: 0,
  maxMessagesPerChat: 0,
  stageMaxPerChat: 20_000,
  maxAttempts: 3,
  backoffBaseMs: 1_000,
  backoffMaxMs: 60_000,
  responseTimeoutMs: 40,
  maxMediaBytes: 1024 * 1024,
  mediaRetentionMs: 30 * 86_400_000,
  uploadTimeoutMs: 60_000,
  mediaDownloadTimeoutMs: 60_000,
  disconnectLimit: 3,
  disconnectWindowMs: 60_000,
  preferPn: false,
  resendPerMinute: 10,
  mediaPhaseCapMs: 3_600_000,
  infraReconnectLimit: 3,
};

export function silentLogger() {
  return pino({ level: "silent" });
}

/** Logger espía (unidad 2d): registra info, warn, error y debug para comprobar que los avisos quedan en el log. */
export interface FakeLogger {
  info: Mock;
  warn: Mock;
  error: Mock;
  debug: Mock;
  child: () => FakeLogger;
}

export function fakeLogger(): FakeLogger {
  const log: FakeLogger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), child: () => log };
  return log;
}

export interface FakeCore extends HistoryCore {
  posted: HistoryEventV2[];
  progress: HistoryProgress[];
  /** Lotes de estados de chat (H5) recibidos por postWaChatStates, en orden. */
  waChatStates: HistoryChatState[][];
  postWaChatStates: M;
  /** Listas completas de fijados (R3) recibidas por postWaPinsSnapshot, en orden. */
  postWaPinsSnapshot: M;
  postHistory: M;
  planMedia: M;
  completeMedia: M;
  abortMedia: M;
  postProgress: M;
  postChatStates: M;
  /** Lotes de estados de importación (un lote por petición) recibidos por postChatStates, en orden. */
  chatStateLotes: HistoryChatStateRequest[][];
  verifyChats: M;
  /** Anclas inferiores que devuelve listAnchors (la base). Las pruebas las rellenan. */
  anclas: HistoryAnchor[];
  listAnchors: M;
  /** Anclas posteriores al rango de una recuperación de ventana (listWindowAnchors). Las pruebas las rellenan. */
  windowAnchors: HistoryWindowAnchor[];
  listWindowAnchors: M;
}

export function fakeCore(): FakeCore {
  const posted: HistoryEventV2[] = [];
  const waChatStates: HistoryChatState[][] = [];
  const chatStateLotes: HistoryChatStateRequest[][] = [];
  const progress: HistoryProgress[] = [];
  const anclas: HistoryAnchor[] = [];
  const windowAnchors: HistoryWindowAnchor[] = [];
  const core = {
    posted,
    progress,
    anclas,
    listAnchors: vi.fn(async () => anclas),
    windowAnchors,
    listWindowAnchors: vi.fn(async (_desde: string) => windowAnchors),
    postHistory: vi.fn(async (event: HistoryEventV2) => {
      posted.push(event);
    }),
    planMedia: vi.fn(async (request: { sha256: string }) => ({
      objectKey: `media/${ORG}/${request.sha256}`,
      alreadyStored: false,
      mode: "direct" as const,
      uploadId: null,
      partSize: null,
      parts: [{ partNumber: 1, url: "https://storage.test/part-1", expiresAt: "2030-01-01T00:00:00.000Z" }],
    })),
    completeMedia: vi.fn(async () => undefined),
    abortMedia: vi.fn(async () => undefined),
    postProgress: vi.fn(async (p: HistoryProgress) => {
      progress.push(p);
    }),
    chatStateLotes,
    // Por defecto el núcleo aplica todos los estados (el chat tiene conversación). Las pruebas cambian la respuesta.
    postChatStates: vi.fn(async (chats: HistoryChatStateRequest[]) => {
      chatStateLotes.push(chats);
      return chats.map((chat) => ({ chatJid: chat.chatJid, updated: true }));
    }),
    waChatStates,
    // Por defecto el núcleo aplica todos los estados. Las pruebas cambian la respuesta (aplicado: false = sin conversación).
    postWaChatStates: vi.fn(async (states: HistoryChatState[]) => {
      waChatStates.push(states);
      return states.map((estado) => ({ chatJid: estado.chatJid, ok: true, aplicado: true }));
    }),
    // Por defecto el núcleo acepta la lista completa de fijados (R3) y no desfija nada.
    postWaPinsSnapshot: vi.fn(async (_snapshot: unknown) => ({ desfijados: 0 })),
    // Por defecto la base da por buenos todos los chats (anclas presentes y mensajes suficientes).
    verifyChats: vi.fn(async (chats: Array<{ chatJid: string; expectedMessages: number }>) =>
      chats.map((chat) => ({
        chatJid: chat.chatJid,
        conversationFound: true,
        messageCount: chat.expectedMessages,
        oldestFound: true,
        newestFound: true,
      })),
    ),
  };
  return core as FakeCore;
}

export interface FakeNet extends HistoryNetwork {
  isConnected: boolean;
  fetchOlder: M;
  resolvePn: M;
  resolveLid: M;
  downloadMedia: M;
  requestPlaceholderResend: M;
}

export function fakeNet(): FakeNet {
  return {
    isConnected: true,
    fetchOlder: vi.fn(async (_key: WAMessageKey, _ts: number, _count: number) => "req-default"),
    downloadMedia: vi.fn(async () => Buffer.from("contenido de prueba")),
    requestPlaceholderResend: vi.fn(async () => undefined),
    resolvePn: vi.fn(async () => null),
    resolveLid: vi.fn(async () => null),
  } as unknown as FakeNet;
}

export function fakeUploader(): ObjectUploader & { put: M } {
  return { put: vi.fn(async () => ({ etag: '"etag-1"' })) };
}

export interface Harness {
  service: HistoryService;
  store: HistoryStore;
  core: FakeCore;
  net: FakeNet;
  uploader: ReturnType<typeof fakeUploader>;
  setNow: (ms: number) => void;
  advance: (ms: number) => void;
}

export function makeHarness(options: {
  config?: Partial<HistoryConfig>;
  file?: string;
  realSleep?: boolean;
  logger?: unknown;
  recuperacion?: Partial<import("../src/history/recuperacion").OpcionesRecuperacion>;
} = {}): Harness {
  const store = new HistoryStore(options.file ?? ":memory:");
  const core = fakeCore();
  const net = fakeNet();
  const uploader = fakeUploader();
  let clock = 1_750_000_000_000;
  const service = new HistoryService({
    store,
    core,
    net,
    uploader,
    config: { ...TEST_CONFIG, ...options.config },
    organizationId: ORG,
    channelId: CHANNEL,
    logger: (options.logger ?? silentLogger()) as ReturnType<typeof silentLogger>,
    now: () => clock,
    // Los lanes usan sleep en bucle: con sleep vacío bloquearían el event loop. Con realSleep, esperas cortas.
    sleep: options.realSleep ? (ms) => new Promise((resolve) => setTimeout(resolve, Math.min(ms, 5))) : async () => undefined,
    random: () => 0.5,
    progressIntervalMs: 1_000_000,
    ...(options.recuperacion ? { recuperacion: options.recuperacion } : {}),
  });
  return {
    service,
    store,
    core,
    net,
    uploader,
    setNow: (ms) => {
      clock = ms;
    },
    advance: (ms) => {
      clock += ms;
    },
  };
}

/**
 * Base de los segundos de prueba. Un `seconds` pequeño (p. ej. 1000) no es una hora válida (rango fijo de
 * src/message-time.ts), así que los tests escriben `BASE_SEGUNDOS_PRUEBA + n`: conserva el orden entre fixtures y queda
 * por debajo de la hora por defecto de waMessage (1.749.996.400).
 */
export const BASE_SEGUNDOS_PRUEBA = 1_700_000_000;

/** Construye un WAMessage mínimo. `seconds` es el timestamp de WhatsApp (segundos). */
export function waMessage(params: {
  id: string;
  jid?: string;
  fromMe?: boolean;
  participant?: string;
  pushName?: string;
  seconds?: number;
  message?: Record<string, unknown> | null;
  stubType?: number;
  stubParams?: string[];
  /** Alias del chat (remoteJidAlt de Baileys): el número cuando el chat es @lid, o viceversa. */
  remoteJidAlt?: string;
  /** Medio sin url, directPath ni mediaKey, como las imágenes de "ver una vez" del historial. Por defecto los medios traen url. */
  sinUrl?: boolean;
}): WAMessage {
  const base = {
    key: {
      remoteJid: params.jid ?? CONTACT,
      fromMe: params.fromMe ?? false,
      id: params.id,
      ...(params.participant ? { participant: params.participant } : {}),
      ...(params.remoteJidAlt ? { remoteJidAlt: params.remoteJidAlt } : {}),
    },
    messageTimestamp: params.seconds ?? 1_750_000_000 - 3_600,
    ...(params.pushName ? { pushName: params.pushName } : {}),
    ...(params.stubType !== undefined ? { messageStubType: params.stubType } : {}),
    ...(params.stubParams ? { messageStubParameters: params.stubParams } : {}),
  };
  return { ...base, message: conDescarga(params.message, params.sinUrl ?? false) } as unknown as WAMessage;
}

const TIPOS_DE_MEDIO = ["imageMessage", "videoMessage", "audioMessage", "documentMessage", "stickerMessage"];

/**
 * Por defecto, cada medio trae url, directPath y mediaKey (como en WhatsApp), para que sea descargable. Con `sinUrl`
 * se quitan esos campos; el contenido restante no cambia.
 */
function conDescarga(message: Record<string, unknown> | null | undefined, sinUrl: boolean): Record<string, unknown> | undefined {
  if (!message) return undefined;
  const salida: Record<string, unknown> = { ...message };
  for (const tipo of TIPOS_DE_MEDIO) {
    const medio = salida[tipo];
    if (!medio || typeof medio !== "object") continue;
    const copia: Record<string, unknown> = { ...(medio as Record<string, unknown>) };
    if (sinUrl) {
      delete copia.url;
      delete copia.directPath;
      delete copia.mediaKey;
    } else {
      if (!("url" in copia)) copia.url = `https://mmg.test/${tipo}`;
      if (!("directPath" in copia)) copia.directPath = `/v/${tipo}`;
      if (!("mediaKey" in copia)) copia.mediaKey = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
    }
    salida[tipo] = copia;
  }
  return salida;
}

/** Batch de historial (sincronización inicial o ON_DEMAND). */
export function syncBatch(params: {
  messages: WAMessage[];
  chats?: Array<{ id: string; name?: string | null; pinned?: unknown; archived?: unknown; conversationTimestamp?: unknown }>;
  isLatest?: boolean;
  onDemandSessionId?: string;
}) {
  return {
    syncType: params.onDemandSessionId ? 6 : 3,
    isLatest: params.isLatest ?? false,
    chats: params.chats ?? [],
    messages: params.messages,
    peerDataRequestSessionId: params.onDemandSessionId ?? null,
  };
}
