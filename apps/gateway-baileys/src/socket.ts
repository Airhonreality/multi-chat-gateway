import {
  downloadMediaMessage,
  makeWASocket,
  useMultiFileAuthState,
  type AuthenticationState,
  type ConnectionState,
  type WAMessage,
  type WAMessageKey,
} from "@whiskeysockets/baileys";
import { logger } from "./logger";
import { InfraError } from "./protocol";
import { SessionVault } from "./vault";

export interface IncomingMessage {
  jid: string;
  text: string;
  id: string;
  timestamp: number;
  pushName: string | null;
  fromMe: boolean;
}

/** Lote de `messaging-history.set` (sincronización inicial, reciente o bajo demanda). */
export interface HistoryBatch {
  /** Valor de proto.HistorySync.HistorySyncType; 6 = ON_DEMAND. */
  syncType: number | null;
  isLatest: boolean;
  chats: Array<{ id: string; name?: string | null }>;
  messages: WAMessage[];
  peerDataRequestSessionId: string | null;
}

export interface BaileysHandlers {
  onQr?: (qr: string) => void;
  onConnected?: () => void;
  onDisconnected?: (error: Error | undefined) => void;
  /** Texto entrante en tiempo real: va al núcleo como InboundEventV1. */
  onMessage?: (message: IncomingMessage) => void;
  /** Resto de mensajes en tiempo real (medios entrantes, todo lo saliente): van al servicio de historial. */
  onRealtime?: (message: WAMessage) => void;
  /** Lotes de historial. */
  onHistorySync?: (batch: HistoryBatch) => void;
}

/** ON_DEMAND en proto.HistorySync.HistorySyncType. */
export const SYNC_TYPE_ON_DEMAND = 6;

function messageText(message: WAMessage): string | null {
  const content = message.message as { conversation?: string; extendedTextMessage?: { text?: string } } | undefined;
  if (!content) return null;
  if (typeof content.conversation === "string") return content.conversation;
  if (content.extendedTextMessage && typeof content.extendedTextMessage.text === "string") {
    return content.extendedTextMessage.text;
  }
  return null;
}

/** Convierte un WAMessage entrante de texto; null si es saliente o no es texto plano. */
function toIncomingText(message: WAMessage): IncomingMessage | null {
  if (message.key.fromMe) return null;
  const text = messageText(message);
  if (!text) return null;
  return {
    jid: message.key.remoteJid ?? "",
    text,
    id: message.key.id ?? "",
    timestamp: typeof message.messageTimestamp === "number" ? message.messageTimestamp : 0,
    pushName: message.pushName ?? null,
    fromMe: false,
  };
}

/** Código HTTP que Baileys adjunta a sus errores (Boom: `output.statusCode`). */
export function whatsappStatusOf(error: unknown): number | undefined {
  const withOutput = error as { output?: { statusCode?: unknown } } | null;
  const code = withOutput?.output?.statusCode;
  return typeof code === "number" ? code : undefined;
}

/**
 * Cliente Baileys: mantiene el socket de WhatsApp Web, gestiona reconexión con backoff
 * exponencial y expone los eventos y operaciones que necesitan el gateway y el servicio de historial.
 * La sesión de auth se persiste en disco (multi-file) y se cifra mediante SessionVault.
 */
export class BaileysClient {
  private socket: ReturnType<typeof makeWASocket> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private backoffMs = 1_000;
  private authState: AuthenticationState | null = null;
  private qr = "";
  private open = false;

  constructor(
    private readonly sessionDir: string,
    private readonly vault: SessionVault,
    public handlers: BaileysHandlers = {},
    private readonly syncFullHistory = true,
  ) {}

  get qrCode(): string {
    return this.qr;
  }

  /** true solo con el socket abierto (conexión establecida con WhatsApp). */
  get isConnected(): boolean {
    return this.open && this.socket !== null;
  }

  async start(): Promise<void> {
    if (this.authState === null) {
      await this.vault.restore();
      const { state } = await useMultiFileAuthState(this.sessionDir);
      this.authState = state;
    }
    this.openSocket(this.authState);
  }

  private openSocket(state: AuthenticationState): void {
    this.stopSocket();
    const sock = makeWASocket({
      auth: state,
      printQRInTerminal: false,
      markOnlineOnConnect: false,
      // Sin esto Baileys solo envía los mensajes recientes en la sincronización inicial.
      syncFullHistory: this.syncFullHistory,
    });
    this.socket = sock;
    this.backoffMs = 1_000;

    sock.ev.on("connection.update", (update: Partial<ConnectionState>) => {
      const { qr, connection, lastDisconnect } = update;
      if (qr) {
        this.qr = qr;
        this.handlers.onQr?.(qr);
      }
      if (connection === "open") {
        this.open = true;
        this.handlers.onConnected?.();
      }
      if (connection === "close") {
        this.open = false;
        this.handlers.onDisconnected?.(lastDisconnect?.error);
        this.scheduleReconnect(state);
      }
    });
    sock.ev.on("messages.upsert", (event) => {
      for (const message of event.messages) {
        const incoming = toIncomingText(message);
        if (incoming) {
          this.handlers.onMessage?.(incoming);
        } else {
          this.handlers.onRealtime?.(message);
        }
      }
    });
    sock.ev.on("messaging-history.set", (set) => {
      this.handlers.onHistorySync?.({
        syncType: set.syncType ?? null,
        isLatest: set.isLatest ?? false,
        chats: (set.chats ?? []).map((chat) => ({ id: chat.id, name: chat.name ?? null })),
        messages: set.messages ?? [],
        peerDataRequestSessionId: set.peerDataRequestSessionId ?? null,
      });
    });
  }

  private scheduleReconnect(state: AuthenticationState): void {
    this.clearReconnectTimer();
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.backoffMs = Math.min(this.backoffMs * 2, 30_000);
      this.openSocket(state);
    }, this.backoffMs);
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private stopSocket(): void {
    this.clearReconnectTimer();
    this.open = false;
    if (this.socket !== null) {
      try {
        this.socket.end(undefined);
      } catch {
        // socket ya cerrado
      }
      this.socket = null;
    }
  }

  async stop(): Promise<void> {
    this.clearReconnectTimer();
    this.stopSocket();
    await this.vault.snapshot().catch(() => undefined);
  }

  async snapshot(): Promise<void> {
    await this.vault.snapshot();
  }

  async sendMessage(jid: string, text: string): Promise<{ providerMessageId: string }> {
    const sock = this.socket;
    if (!sock) throw new Error("socket_no_conectado");
    const normalizedJid = jid.includes("@") ? jid : `${jid}@s.us`;
    const result = await sock.sendMessage(normalizedJid, { text });
    const id = result?.key?.id ?? "";
    return { providerMessageId: id };
  }

  /* ----------------- operaciones para el servicio de historial ----------------- */

  private openSockOrThrow(): ReturnType<typeof makeWASocket> {
    if (!this.socket || !this.open) throw new InfraError("socket_no_conectado");
    return this.socket;
  }

  /**
   * Pide un bloque de mensajes anteriores a `oldestKey`. Devuelve el id de la petición: la respuesta
   * llega después como `messaging-history.set` con ese `peerDataRequestSessionId`.
   * `oldestTsMs` va en milisegundos (el campo de Baileys es oldestMsgTimestampMs).
   */
  async fetchOlder(oldestKey: WAMessageKey, oldestTsMs: number, count: number): Promise<string> {
    const sock = this.openSockOrThrow();
    return sock.fetchMessageHistory(count, oldestKey, oldestTsMs);
  }

  /** Descarga el medio descifrado. Si la URL expiró, Baileys pide a WhatsApp que la regenere (reuploadRequest). */
  async downloadMedia(message: WAMessage): Promise<Buffer> {
    const sock = this.openSockOrThrow();
    return downloadMediaMessage(message, "buffer", {}, {
      logger,
      reuploadRequest: (m: WAMessage) => sock.updateMediaMessage(m),
    });
  }

  /** Pide al teléfono que reenvíe el mensaje (medio que ya no está en los servidores). */
  async requestPlaceholderResend(key: WAMessageKey): Promise<void> {
    const sock = this.openSockOrThrow();
    await sock.requestPlaceholderResend(key);
  }
}
