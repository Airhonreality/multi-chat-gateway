import {
  makeWASocket,
  useMultiFileAuthState,
  type AuthenticationState,
  type ConnectionState,
  type WAMessage,
} from "@whiskeysockets/baileys";
import { SessionVault } from "./vault";

export interface IncomingMessage {
  jid: string;
  text: string;
  id: string;
  timestamp: number;
  pushName: string | null;
  fromMe: boolean;
}

export interface BaileysHandlers {
  onQr?: (qr: string) => void;
  onConnected?: () => void;
  onDisconnected?: (error: Error | undefined) => void;
  onMessage?: (message: IncomingMessage) => void;
}

function messageText(message: WAMessage): string | null {
  const content = message.message as { conversation?: string; extendedTextMessage?: { text?: string } } | undefined;
  if (!content) return null;
  if (typeof content.conversation === "string") return content.conversation;
  if (content.extendedTextMessage && typeof content.extendedTextMessage.text === "string") {
    return content.extendedTextMessage.text;
  }
  return null;
}

/**
 * Cliente Baileys: mantiene el socket de WhatsApp Web, gestiona reconexión con backoff
 * exponencial y expone los eventos que el gateway necesita (QR, conexión, mensajes).
 * La sesión de auth se persiste en disco (multi-file) y se cifra mediante SessionVault.
 */
export class BaileysClient {
  private socket: ReturnType<typeof makeWASocket> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private backoffMs = 1_000;
  private authState: AuthenticationState | null = null;
  private qr = "";

  constructor(
    private readonly sessionDir: string,
    private readonly vault: SessionVault,
    public handlers: BaileysHandlers = {},
  ) {}

  get qrCode(): string {
    return this.qr;
  }

  get isConnected(): boolean {
    return this.socket !== null;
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
        this.handlers.onConnected?.();
      }
      if (connection === "close") {
        this.handlers.onDisconnected?.(lastDisconnect?.error);
        this.scheduleReconnect(state);
      }
    });
    sock.ev.on("messages.upsert", (event) => {
      for (const message of event.messages) {
        if (message.key.fromMe) continue;
        const text = messageText(message);
        if (!text) continue;
        this.handlers.onMessage?.({
          jid: message.key.remoteJid ?? "",
          text,
          id: message.key.id ?? "",
          timestamp: message.messageTimestamp ?? 0,
          pushName: message.pushName ?? null,
          fromMe: !!message.key.fromMe,
        });
      }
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
}
