import {
  downloadMediaMessage,
  fetchLatestBaileysVersion,
  fetchLatestWaWebVersion,
  jidNormalizedUser,
  makeWASocket,
  useMultiFileAuthState,
  type AuthenticationState,
  type ConnectionState,
  type WAMessage,
  type WAMessageKey,
} from "@whiskeysockets/baileys";
import { logger } from "./logger";
import { loggerParaBaileys } from "./baileys-logger";
import type { CaptureSource, CredsLike } from "./raw-capture";
import { InfraError } from "./protocol";
import { resolveSendJid } from "./history/identity";
import { contactNamesOf, type ContactName } from "./history/contact-names";
import type { ChatBaileys } from "./history/chat-estado";
import { segundosDeMensaje } from "./message-time";
import { SessionVault } from "./vault";
import { resolveSyncMarker } from "./sync-marker";
import { promises as fs } from "node:fs";
import { RecolectorFijados, ResincronizacionFijados, esperarFinDeBuffer } from "./app-state-resync";
import { EsperaExponencial } from "./history/espera-exponencial";

export interface IncomingMessage {
  jid: string;
  text: string;
  id: string;
  /** Segundos del mensaje en WhatsApp; null si no trae una hora válida (el gateway usa la de recepción y avisa, D69). */
  timestamp: number | null;
  pushName: string | null;
  fromMe: boolean;
  /** Participante que escribe en un grupo (key.participant); null en un chat individual (unidad 2e, DP2 regla 3). */
  participant?: string | null;
  /** Alias del chat que trae el propio mensaje (key.remoteJidAlt), normalmente el número cuando el chat es @lid (C5). */
  alternateJid?: string | null;
  /** Alias del participante que trae el propio mensaje (key.participantAlt). */
  participantAlternateJid?: string | null;
}

/** Lote de `messaging-history.set` (sincronización inicial, reciente o bajo demanda). */
export interface HistoryBatch {
  /** Valor de proto.HistorySync.HistorySyncType; 6 = ON_DEMAND. */
  syncType: number | null;
  isLatest: boolean;
  /** Chats del lote. Además del nombre, el estado de WhatsApp de cada chat (H5): fijado, archivado y última actividad. */
  chats: Array<ChatBaileys & { id: string; name?: string | null }>;
  /** Nombres de contacto del lote (PUSH_NAME y contactos de la sincronización). Solo nombres reales. */
  contacts?: ContactName[];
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
  /** Clave de cada texto entrante en tiempo real: ancla el chat para el backfill del historial (no encola evento). */
  onAnchor?: (message: WAMessage) => void;
  /** Lotes de historial. */
  onHistorySync?: (batch: HistoryBatch) => void;
  /** Nombres de contacto en tiempo real (`contacts.upsert`). No crean chats. */
  onContacts?: (contacts: ContactName[]) => void;
  /**
   * Estado de chats (H5): `chats.upsert` y `chats.update`. `completo` es false: un campo ausente no cambia nada. Los
   * lotes de historial llegan por `onHistorySync` con su propio estado.
   */
  onChatState?: (chats: ChatBaileys[], completo: boolean) => void;
  /**
   * Lista COMPLETA de chats fijados tras una instantánea completa del app state (R3). Solo se llama con una instantánea
   * aplicada; si lanza, la resincronización entera se reintenta.
   */
  onFijadosCompletos?: (chatJids: string[]) => Promise<void>;
  /**
   * Antes de enviar los fijados de una instantánea completa: identidades LID de los contactos con conversación (sesión 3).
   * Un fallo no impide enviar los fijados ni reintenta la resincronización (ver app-state-resync.ts).
   */
  onIdentidadesLid?: () => Promise<void>;
  /**
   * Cada socket nuevo (también en las reconexiones), con sus credenciales de apertura. La captura cruda de la primera
   * conexión se engancha aquí (src/raw-capture-session.ts). Un fallo en este hook no impide abrir el socket.
   */
  onSocket?: (source: CaptureSource, creds: CredsLike) => void;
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

/**
 * Los estados de WhatsApp (historias) llegan con remoteJid `status@broadcast`: no son chats de un contacto
 * y no deben crear conversación en la bandeja.
 */
export function esEstado(jid: string | null | undefined): boolean {
  return typeof jid === "string" && (jid === "status@broadcast" || jid.endsWith("@broadcast"));
}

/** Convierte un WAMessage entrante de texto; null si es saliente o no es texto plano. La hora pasa por el conversor único. */
export function toIncomingText(message: WAMessage): IncomingMessage | null {
  if (message.key.fromMe) return null;
  const text = messageText(message);
  if (!text) return null;
  return {
    jid: message.key.remoteJid ?? "",
    text,
    id: message.key.id ?? "",
    timestamp: segundosDeMensaje(message.messageTimestamp),
    pushName: message.pushName ?? null,
    fromMe: false,
    participant: message.key.participant ?? null,
    alternateJid: message.key.remoteJidAlt ?? null,
    participantAlternateJid: message.key.participantAlt ?? null,
  };
}

/** Código HTTP que Baileys adjunta a sus errores (Boom: `output.statusCode`). */
export function whatsappStatusOf(error: unknown): number | undefined {
  const withOutput = error as { output?: { statusCode?: unknown } } | null;
  const code = withOutput?.output?.statusCode;
  return typeof code === "number" ? code : undefined;
}

/**
 * Decide si un 401 es una desvinculación confirmada (se borra la sesión y WhatsApp pedirá QR) o un
 * conflicto transitorio (otro socket con el mismo número). El motivo está en el nodo `conflict`
 * (`attrs.type`). Baileys 7.2+ guarda en `error.data` ese nodo, o el primer hijo de `stream:error`;
 * versiones anteriores guardaban el `stream:error` con `content`. Sin conflicto (fallo de autenticación
 * directo) se trata como desvinculación, salvo el 516, que se reintenta como antes de 7.2.
 */
export function esDesvinculacionConfirmada(error: unknown): boolean {
  const data = (error as { data?: unknown } | null)?.data as
    | { tag?: string; attrs?: Record<string, string>; content?: unknown }
    | undefined;
  // Baileys 7.2+ (lib/Socket/socket.js): `data` es el primer hijo de <stream:error>, o el propio nodo si no tiene hijos.
  // Un <conflict> llega con 401 aunque su tipo sea otro (antes era 440); solo device_removed es desvinculación.
  if (data?.tag === "conflict") return data.attrs?.type === "device_removed";
  // Baileys 7.2+ reporta el código 516 como 401 (antes llegaba como 516 y se reintentaba). Se conserva el reintento.
  if (data?.attrs?.code === "516") return false;
  // `data` es un hijo de stream:error que no es conflict (p. ej. <ack/>). El código (516 o 401) está en el nodo padre,
  // que el error de Baileys no conserva: no se puede confirmar la desvinculación. Se reintenta; borrar la sesión obliga a QR.
  if (data?.tag && data.tag !== "stream:error") return false;
  // Forma con los hijos dentro de `data`: un <conflict> decide.
  const children = Array.isArray(data?.content) ? (data.content as Array<{ tag?: string; attrs?: Record<string, string> }>) : [];
  const conflict = children.find((child) => child?.tag === "conflict");
  if (!conflict) return true;
  return conflict.attrs?.type === "device_removed";
}

/**
 * Cliente Baileys: mantiene el socket de WhatsApp Web, gestiona reconexión con backoff
 * exponencial y expone los eventos y operaciones que necesitan el gateway y el servicio de historial.
 * La sesión de auth se persiste en disco (multi-file) y se cifra mediante SessionVault.
 */
export class BaileysClient {
  private socket: ReturnType<typeof makeWASocket> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  /** Espera de reconexión: 1 s, 2 s, 4 s… hasta 30 s. Sin tope de intentos; se reinicia al abrir (C3). */
  private readonly espera = new EsperaExponencial(1_000, 30_000);
  private authState: AuthenticationState | null = null;
  private saveCreds: (() => Promise<void>) | null = null;
  private qr = "";
  private waVersion: [number, number, number] | undefined;
  private open = false;
  /** Cierres 500 seguidos sin conexión abierta entre ellos. */
  private status500 = 0;
  private stopping = false;
  /** Resincronización de fijados del socket actual (una por conexión, ver app-state-resync.ts). */
  private resincronizacion: ResincronizacionFijados | null = null;

  constructor(
    private readonly sessionDir: string,
    private readonly vault: SessionVault,
    public handlers: BaileysHandlers = {},
    private readonly syncFullHistory = true,
    /** true si el almacén de historial del gateway está vacío: fuerza la sincronización completa al reconectar. */
    private readonly historyEmpty: () => boolean = () => false,
    /** Reloj de recepción (ms): marca de los nombres de contacto, que no traen tiempo propio (D64). Inyectable en pruebas. */
    private readonly ahora: () => number = () => Date.now(),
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
      const { state, saveCreds } = await useMultiFileAuthState(this.sessionDir);
      this.authState = state;
      this.saveCreds = saveCreds;
    }
    await this.resolveWaVersion();
    this.openSocket(this.authState);
  }

  /**
   * Versión del protocolo de WhatsApp Web. Si es antigua, WhatsApp rechaza la conexión con 405 ("Connection
   * Failure") en cada intento. Se pide la última publicada por Baileys; si no hay red hacia GitHub, se usa la
   * que trae el paquete (y se avisa en el log). Se resuelve una vez por proceso.
   */
  private async resolveWaVersion(): Promise<void> {
    if (this.waVersion !== undefined) return;
    // 1) WhatsApp Web publica su revisión actual: es la fuente que responde hoy.
    try {
      const { version, isLatest } = await fetchLatestWaWebVersion({ signal: AbortSignal.timeout(10_000) });
      this.waVersion = version;
      if (isLatest) return;
      logger.warn({ version }, "gateway.wa_version.web_not_latest");
      return;
    } catch (error) {
      logger.warn({ error: String(error) }, "gateway.wa_version.web_unavailable");
    }
    // 2) Repositorio de Baileys (en algunas versiones de la librería ya no existe y devuelve 404).
    try {
      const { version, isLatest } = await fetchLatestBaileysVersion({ signal: AbortSignal.timeout(10_000) });
      this.waVersion = version;
      if (!isLatest) logger.warn({ version }, "gateway.wa_version.fallback");
    } catch (error) {
      logger.warn({ error: String(error) }, "gateway.wa_version.unavailable");
    }
  }

  private openSocket(state: AuthenticationState): void {
    this.stopSocket();
    // Solo la marca de sincronización (en memoria): ver sync-marker.ts. Las claves y la identidad no se tocan.
    state.creds.accountSyncCounter = resolveSyncMarker(state.creds.accountSyncCounter, this.historyEmpty());
    const sock = makeWASocket({
      auth: state,
      printQRInTerminal: false,
      markOnlineOnConnect: false,
      // Sin esto Baileys solo envía los mensajes recientes en la sincronización inicial.
      syncFullHistory: this.syncFullHistory,
      // El stream:error 515 (reinicio tras vincular) no es un error: ver src/baileys-logger.ts.
      logger: loggerParaBaileys(logger.child({ class: "baileys" })),
      ...(this.waVersion !== undefined ? { version: this.waVersion } : {}),
    });
    this.socket = sock;
    // La versión y las claves se leen/escriben por el mismo almacén que usa Baileys (sock.authState, con caché).
    const recolector = new RecolectorFijados();
    this.resincronizacion = new ResincronizacionFijados({
      reiniciarVersion: async (coleccion) => {
        await sock.authState.keys.set({ "app-state-sync-version": { [coleccion]: null } });
      },
      resincronizar: (colecciones, isInitialSync) =>
        sock.resyncAppState(colecciones as Parameters<typeof sock.resyncAppState>[0], isInitialSync),
      // Una instantánea aplicada deja la versión guardada en un número mayor que 0 (una que falla la deja en 0).
      versionGuardada: async (coleccion) => {
        const { [coleccion]: estado } = await sock.authState.keys.get("app-state-sync-version", [coleccion]);
        return Number(estado?.version ?? 0);
      },
      esperarVaciado: () => esperarFinDeBuffer(sock.ev),
      recolector,
      enviarFijados: async (chatJids) => {
        if (!this.handlers.onFijadosCompletos) throw new Error("sin receptor de fijados");
        await this.handlers.onFijadosCompletos(chatJids);
      },
      identidadesLid: () => this.handlers.onIdentidadesLid?.() ?? Promise.resolve(),
      log: {
        info: (obj, msg) => logger.info(obj, msg),
        warn: (obj, msg) => logger.warn(obj, msg),
      },
    });
    try {
      this.handlers.onSocket?.(sock.ev as unknown as CaptureSource, state.creds);
    } catch (error) {
      logger.warn({ error: String(error) }, "gateway.socket_hook_failed");
    }

    // Tras escanear el QR, Baileys actualiza las credenciales (identidad del dispositivo vinculado). Si no se
    // guardan, la siguiente conexión llega sin vincular y WhatsApp responde 401 en bucle.
    sock.ev.on("creds.update", () => {
      void (async () => {
        await this.saveCreds?.();
        await this.vault.snapshot();
      })().catch((error) => logger.warn({ error: String(error) }, "gateway.creds_save_failed"));
    });

    sock.ev.on("connection.update", (update: Partial<ConnectionState>) => {
      // Un socket que ya fue reemplazado (p. ej. el de antes del reinicio 515) no puede tocar el estado:
      // su cierre tumbaba el socket nuevo, ya abierto, y dejaba el gateway "desconectado".
      if (this.socket !== sock) return;
      const { qr, connection, lastDisconnect } = update;
      if (qr) {
        this.qr = qr;
        this.handlers.onQr?.(qr);
      }
      if (connection === "open") {
        this.open = true;
        this.status500 = 0;
        this.espera.exito();
        this.qr = "";
        this.handlers.onConnected?.();
        this.resincronizacion?.iniciar();
      }
      if (connection === "close") {
        this.open = false;
        this.resincronizacion?.cancelar();
        this.handlers.onDisconnected?.(lastDisconnect?.error);
        const code = whatsappStatusOf(lastDisconnect?.error);
        // 401 con desvinculación confirmada o 500 = sesión inválida: hay que borrar las credenciales y dejar
        // que WhatsApp pida un QR nuevo. Un 401 por conflicto (p. ej. otro socket) no borra nada: se reintenta.
        // 500 suelto (p. ej. "Stream Errored (ack)") es un fallo transitorio de flujo: no basta para borrar la sesión.
        // Solo se considera inválida tras 3 cierres 500 seguidos sin abrir conexión.
        if (code === 500) this.status500 += 1;
        const sesionInvalida =
          (code === 500 && this.status500 >= 3) || (code === 401 && esDesvinculacionConfirmada(lastDisconnect?.error));
        if (code === 401 && !sesionInvalida) logger.warn({ code }, "gateway.session_conflict_retry");
        if (code === 440) {
          // Otro cliente tomó la sesión (connectionReplaced). Reconectar la expulsaría a él y el ciclo no acabaría
          // nunca (C4): el gateway se queda desconectado con motivo connection_replaced hasta reiniciarlo.
          logger.warn({ code }, "gateway.connection_replaced_stop");
          return;
        }
        if (sesionInvalida) {
          void this.resetSession();
        } else {
          this.scheduleReconnect(state);
        }
      }
    });
    sock.ev.on("messages.upsert", (event) => {
      for (const message of event.messages) {
        const incoming = toIncomingText(message);
        if (incoming) {
          this.handlers.onAnchor?.(message);
          this.handlers.onMessage?.(incoming);
        } else {
          this.handlers.onRealtime?.(message);
        }
      }
    });
    sock.ev.on("contacts.upsert", (contacts) => {
      const names = contactNamesOf(contacts, this.ahora());
      if (names.length > 0) this.handlers.onContacts?.(names);
    });
    sock.ev.on("chats.upsert", (chats) => {
      recolector.observar(chats);
      this.handlers.onChatState?.(chats, false);
    });
    sock.ev.on("chats.update", (updates) => {
      recolector.observar(updates);
      this.handlers.onChatState?.(updates, false);
    });
    sock.ev.on("messaging-history.set", (set) => {
      this.handlers.onHistorySync?.({
        syncType: set.syncType ?? null,
        isLatest: set.isLatest ?? false,
        chats: (set.chats ?? []).flatMap((chat) =>
          chat.id
            ? [
                {
                  id: chat.id,
                  name: chat.name ?? null,
                  pinned: chat.pinned,
                  archived: chat.archived,
                  conversationTimestamp: chat.conversationTimestamp,
                },
              ]
            : [],
        ),
        contacts: contactNamesOf(set.contacts ?? [], this.ahora()),
        messages: set.messages ?? [],
        peerDataRequestSessionId: set.peerDataRequestSessionId ?? null,
      });
    });
  }

  private async resetSession(): Promise<void> {
    this.clearReconnectTimer();
    this.stopSocket();
    this.authState = null;
    this.saveCreds = null;
    this.qr = "";
    try {
      await fs.rm(this.sessionDir, { recursive: true, force: true });
      await this.vault.clear();
      logger.warn("gateway.session_reset");
    } catch (error) {
      logger.warn({ error: String(error) }, "gateway.session_reset_failed");
    }
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.start().catch((error) => logger.warn({ error: String(error) }, "gateway.restart_after_reset_failed"));
    }, 2_000);
  }

  private scheduleReconnect(state: AuthenticationState): void {
    this.clearReconnectTimer();
    const ahora = Date.now();
    const { siguienteMs } = this.espera.fallo(ahora);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.openSocket(state);
    }, Math.max(0, siguienteMs - Date.now()));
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
    this.resincronizacion?.cancelar();
    this.resincronizacion = null;
    if (this.socket !== null) {
      try {
        this.socket.end(undefined);
      } catch {
        // socket ya cerrado
      }
      this.socket = null;
    }
  }

  /** true una vez pedido el parado del proceso: los cierres que provoca no son desconexiones reales. */
  get isStopping(): boolean {
    return this.stopping;
  }

  async stop(): Promise<void> {
    this.stopping = true;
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
    const destino = await resolveSendJid(jid, (lid) => this.resolvePn(lid));
    const result = await sock.sendMessage(destino, { text });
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
   * `oldestTs` va en SEGUNDOS, la misma unidad que la marca del ancla (D27). Baileys lo llama
   * oldestMsgTimestampMs, pero el valor que WhatsApp espera es en segundos: se pasa tal cual.
   */
  async fetchOlder(oldestKey: WAMessageKey, oldestTs: number, count: number): Promise<string> {
    const sock = this.openSockOrThrow();
    return sock.fetchMessageHistory(count, oldestKey, oldestTs);
  }

  /**
   * Número (@s.whatsapp.net) de un @lid según el almacén de mapeos de Baileys (archivos lid-mapping-*).
   * Solo lectura local: no hace ninguna petición a WhatsApp.
   */
  async resolvePn(lid: string): Promise<string | null> {
    const repo = this.socket?.signalRepository;
    if (!repo) return null;
    const pn = await repo.lidMapping.getPNForLID(lid);
    return pn ? jidNormalizedUser(pn) : null;
  }

  /**
   * @lid de un número (@s.whatsapp.net) según el almacén de mapeos de Baileys: la búsqueda inversa de resolvePn.
   * `useUSync: false` impide la consulta a WhatsApp: solo se lee lo que el almacén ya conoce.
   */
  async resolveLid(telefono: string): Promise<string | null> {
    const repo = this.socket?.signalRepository;
    if (!repo) return null;
    const lid = await repo.lidMapping.getLIDForPN(telefono, { useUSync: false });
    return lid ? jidNormalizedUser(lid) : null;
  }

  /**
   * Descarga el medio descifrado. Si la URL expiró, Baileys pide a WhatsApp que la regenere (reuploadRequest).
   * `signal` cancela la descarga HTTP (el servicio de historial pone el límite de tiempo, ver history/service.ts).
   */
  async downloadMedia(message: WAMessage, signal?: AbortSignal): Promise<Buffer> {
    const sock = this.openSockOrThrow();
    return downloadMediaMessage(message, "buffer", { options: signal ? { signal } : {} }, {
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
