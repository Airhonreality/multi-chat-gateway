import type { GatewayConfig } from "./config";
import type { Logger } from "pino";
import type { GatewayAckBody, GatewayCommand } from "@agency/channel-baileys-client";
import type { InboundEventV1 } from "@agency/contracts";
import { DisconnectReason } from "@whiskeysockets/baileys";
import { BaileysClient, esEstado, type HistoryBatch, type IncomingMessage } from "./socket";
import { CoreClient } from "./protocol";
import { SessionVault } from "./vault";
import type { HistoryService } from "./history/service";
import { observacionDeMensaje } from "./history/contact-names";
import { cuentaComoDesconexion } from "./history/rate-guard";
import { telefonoDeLid } from "./lid-resolution";
import { Metricas } from "./metricas";
import { CODIGO_LIMITE, SendGuard, clasificarErrorDeEnvio, codigoHttpDeError, topeDiarioDesdeEntorno } from "./send-guard";
import { esNombreReal } from "@agency/core/src/identity";
import { RANGO_FUENTE, resolverNombre, type NombreResuelto, type ObservacionNombre } from "@agency/core/src/pipeline/nombres";

type AckResult = GatewayAckBody["result"];
/** Participante de un mensaje de grupo en el evento (unidad 2f, D75). */
type InboundParticipant = NonNullable<InboundEventV1["participant"]>;

export class Gateway {
  qr = "";
  private polling = false;
  /** Pacing, pausa de WhatsApp y tope diario de los envíos en vivo (A5). */
  private readonly sendGuard = new SendGuard({ topeDiario: topeDiarioDesdeEntorno() });
  /** Contadores para GET /api/gateway/metrics (A8). */
  readonly metricas = new Metricas();
  /** Mensajes de estados (status@broadcast) descartados desde el arranque del proceso. */
  estadosOmitidos = 0;

  constructor(
    public readonly config: GatewayConfig,
    public readonly logger: Logger,
    public readonly client: BaileysClient,
    public readonly core: CoreClient,
    public readonly vault: SessionVault,
    public readonly history: HistoryService,
    /** Reloj de recepción (ms): hora de un mensaje entrante que WhatsApp no trae válida (D69). Inyectable en pruebas. */
    private readonly ahora: () => number = () => Date.now(),
  ) {
    this.wireHandlers();
  }

  private wireHandlers(): void {
    this.client.handlers.onQr = (qr) => {
      this.qr = qr;
      void this.core.postHealth("qr", { qr }).catch((error) => {
        this.logger.warn({ error: String(error) }, "gateway.qr_post_failed");
      });
    };
    this.client.handlers.onConnected = () => {
      // El QR ya fue escaneado: no debe seguir anunciándose como pendiente (qrPending del latido).
      this.qr = "";
      this.history.noteConnected();
      void this.core.postHealth("connected", {}).catch((error) => {
        this.logger.warn({ error: String(error) }, "gateway.connected_post_failed");
      });
    };
    this.client.handlers.onDisconnected = (error) => {
      const statusCode = error instanceof Error && "output" in error && error.output ? (error.output as { statusCode?: number }).statusCode : undefined;
      const healthType =
        statusCode === DisconnectReason.loggedOut || statusCode === DisconnectReason.badSession ? "session_closed"
        : statusCode === DisconnectReason.connectionReplaced ? "connection_replaced"
        : "disconnected";
      this.logger.warn(
        { whatsappStatus: statusCode, reason: error instanceof Error ? error.message : String(error), healthType },
        "gateway.whatsapp_disconnected",
      );
      // Todo cierre cuenta para el inicio del hueco de la recuperación (U4, D116), no solo los de la pausa automática.
      this.history.noteConnectionClosed();
      this.metricas.incrementar("conexion.cierres");
      if (statusCode === DisconnectReason.connectionReplaced) this.metricas.incrementar("sesion.reemplazada");
      // Solo cuentan para la pausa automática los cierres que no son del propio parado, ni 408 (QR caducado) ni 515.
      if (healthType === "disconnected" && cuentaComoDesconexion({ statusCode, parando: this.client.isStopping })) {
        this.history.noteDisconnect();
      }
      void this.core.postHealth(healthType, {}).catch((err) => {
        this.logger.warn({ error: String(err) }, "gateway.disconnected_post_failed");
      });
    };
    this.client.handlers.onMessage = (message) => {
      // Los estados no van al webhook: no son un chat y no deben crear conversación. Solo se cuentan (sin datos del remitente).
      if (esEstado(message.jid)) {
        this.estadosOmitidos += 1;
        this.logger.info({ omitidos: this.estadosOmitidos }, "gateway.status_skipped");
        return;
      }
      void this.handleInbound(message).catch((error) => {
        this.logger.warn({ error: String(error) }, "gateway.inbound_post_failed");
      });
    };
    this.client.handlers.onAnchor = (message) => {
      try {
        this.history.anchorRealtime(message);
      } catch (error) {
        this.logger.warn({ error: String(error) }, "gateway.anchor_failed");
      }
    };
    this.client.handlers.onRealtime = (message) => {
      try {
        this.history.captureRealtime(message);
      } catch (error) {
        this.logger.warn({ error: String(error) }, "gateway.realtime_capture_failed");
      }
    };
    this.client.handlers.onContacts = (names) => {
      try {
        this.history.captureContacts(names);
      } catch (error) {
        this.logger.warn({ error: String(error) }, "gateway.contacts_capture_failed");
      }
    };
    this.client.handlers.onFijadosCompletos = (chatJids) => this.history.enviarFijadosCompletos(chatJids);
    this.client.handlers.onIdentidadesLid = () => this.history.registrarIdentidadesLid();
    this.client.handlers.onChatState = (chats, completo) => {
      try {
        this.history.captureWaChatState(chats, completo);
      } catch (error) {
        this.logger.warn({ error: String(error) }, "gateway.chat_state_capture_failed");
      }
    };
    this.client.handlers.onHistorySync = (batch: HistoryBatch) => {
      try {
        this.history.captureSync(batch);
      } catch (error) {
        this.logger.warn({ error: String(error) }, "gateway.history_capture_failed");
      }
    };
  }

  /** Texto entrante en tiempo real: InboundEventV1 (dispara el flujo normal del núcleo). */
  private async toEvent(message: IncomingMessage): Promise<InboundEventV1> {
    const alternateContactId = await this.phoneJidOfLid(message.jid, message.alternateJid);
    const marca = this.marcaDelEntrante(message);
    this.observarNombre(message, marca);
    const nombre = this.nombreDelEntrante(message, alternateContactId, marca);
    const participante = await this.participanteDelEntrante(message, marca);
    return {
      schemaVersion: 1,
      organizationId: this.config.organizationId,
      channelId: this.config.channelId,
      provider: "baileys-gateway",
      providerEventId: message.id,
      providerMessageId: message.id,
      externalContactId: message.jid,
      ...(alternateContactId ? { alternateContactId } : {}),
      contactDisplayName: nombre?.texto ?? null,
      ...(nombre ? { contactDisplayNameRango: nombre.rango, contactDisplayNameMarca: nombre.marca } : {}),
      ...(participante ? { participant: participante } : {}),
      occurredAt: new Date(marca).toISOString(),
      direction: "inbound",
      content: { type: "text", text: message.text },
    };
  }

  /**
   * Marca del mensaje entrante en ms (D69): su hora en WhatsApp. Si WhatsApp no trae una hora válida, la hora de recepción
   * del reloj del gateway, con un aviso con el id del mensaje. Nunca 1970.
   */
  private marcaDelEntrante(message: IncomingMessage): number {
    if (message.timestamp !== null) return message.timestamp * 1000;
    this.logger.warn({ messageId: message.id }, "gateway.hora_mensaje_invalida");
    return this.ahora();
  }

  /**
   * Observación de nombre del mensaje entrante (DP2, unidades 2e y 2f, D74): el pushName, de rango 1 y con la marca del propio
   * mensaje, se guarda en la tienda para su sujeto: el participante en un grupo y el contacto en un chat individual. Sin pushName
   * real, sin participante en un grupo, o si el mensaje es propio, no hay observación (observacionDeMensaje). Un fallo de la
   * tienda no pierde el mensaje: queda un aviso.
   */
  private observarNombre(message: IncomingMessage, marca: number): void {
    const observacion = observacionDeMensaje({
      jid: message.jid,
      participant: message.participant,
      fromMe: message.fromMe,
      pushName: message.pushName,
      marcaMs: marca,
    });
    if (!observacion) return;
    try {
      this.history.captureContacts([observacion]);
    } catch (error) {
      this.logger.warn({ error: String(error) }, "gateway.name_store_failed");
    }
  }

  /**
   * Nombre que el evento lleva al núcleo (DP2, unidad 2c): el que gana entre el pushName del mensaje (rango 1, con la marca
   * del propio mensaje, `marca`) y lo que la tienda del gateway guarda del contacto (agenda o pushName del historial), con su
   * rango y su marca. Es la misma regla que el núcleo: gana el rango mayor y, con el mismo rango, la marca más reciente. Sin
   * nombre real, null. En un grupo el evento describe al grupo: su pushName (del participante) no entra aquí (unidad 2e).
   */
  private nombreDelEntrante(message: IncomingMessage, alternateContactId: string | null, marca: number): NombreResuelto | null {
    const observaciones: ObservacionNombre[] = [];
    if (!message.jid.endsWith("@g.us") && esNombreReal(message.pushName)) {
      observaciones.push({ id: message.jid, texto: message.pushName ?? "", fuente: "pushName", marca });
    }
    observaciones.push(...this.observacionesGuardadas(message.jid, alternateContactId));
    return resolverNombre(observaciones);
  }

  /**
   * Lo que la tienda del gateway guarda de un JID (agenda o pushName, con su rango y su marca) como observación de la regla
   * DP2. Un nombre guardado sin rango (heredado, 0) no se envía: el evento solo lleva nombres con rango. Una lectura fallida no
   * pierde el mensaje: queda un aviso y no hay observación.
   */
  private observacionGuardada(jid: string): ObservacionNombre | null {
    let guardado: NombreResuelto | null = null;
    try {
      guardado = this.history.nombreGuardado(jid);
    } catch (error) {
      // Sin el nombre guardado el mensaje sale igual, con su pushName: una lectura fallida no puede perder el mensaje.
      this.logger.warn({ error: String(error) }, "gateway.stored_name_failed");
    }
    if (!guardado || guardado.rango < RANGO_FUENTE.pushName) return null;
    return { id: jid, texto: guardado.texto, fuente: guardado.fuente, marca: guardado.marca, rango: guardado.rango };
  }

  /**
   * Observaciones guardadas de un JID y de su teléfono alternativo (unidad 2h, D84): la misma consulta para el chat y para el
   * participante de un grupo. Sin teléfono, solo cuenta el JID. Cada identificador aporta lo que la tienda guarda bajo él.
   */
  private observacionesGuardadas(jid: string, alternateJid: string | null): ObservacionNombre[] {
    const jids = new Set([jid, ...(alternateJid ? [alternateJid] : [])]);
    const observaciones: ObservacionNombre[] = [];
    for (const id of jids) {
      const guardada = this.observacionGuardada(id);
      if (guardada) observaciones.push(guardada);
    }
    return observaciones;
  }

  /**
   * Nombre de un participante de grupo (unidad 2f, D75; unidad 2h, D84): el que gana entre su pushName (rango 1, con la marca del
   * mensaje) y lo que la tienda guarda bajo su JID y bajo su teléfono alternativo, con la misma regla que el chat. Null si no
   * hay un nombre real.
   */
  private nombreDelParticipante(
    participante: string,
    alternateJid: string | null,
    pushName: string | null,
    marca: number,
  ): NombreResuelto | null {
    const observaciones: ObservacionNombre[] = [];
    if (esNombreReal(pushName)) observaciones.push({ id: participante, texto: pushName ?? "", fuente: "pushName", marca });
    observaciones.push(...this.observacionesGuardadas(participante, alternateJid));
    return resolverNombre(observaciones);
  }

  /**
   * Participante de un mensaje de grupo para el evento (unidad 2f, D75): su JID y el nombre que gana para él, con su rango y su
   * marca. Si llega con @lid y el almacén de Baileys conoce su teléfono, lo lleva como `alternateJid` (unidad 2g, D78), con la
   * misma consulta que los chats; ese mismo teléfono se mira también para su nombre guardado (unidad 2h, D84). Sin participante
   * (chat individual o grupo sin participante), null. Sin nombre real, el participante va con su JID y sin rango ni marca: el
   * núcleo fija el remitente con su número. El nombre del grupo no se toma de aquí (unidad 2e).
   */
  private async participanteDelEntrante(message: IncomingMessage, marca: number): Promise<InboundParticipant | null> {
    if (!message.jid.endsWith("@g.us") || !message.participant) return null;
    const alternateJid = await this.phoneJidOfLid(message.participant, message.participantAlternateJid);
    const nombre = this.nombreDelParticipante(message.participant, alternateJid, message.pushName, marca);
    return {
      jid: message.participant,
      displayName: nombre?.texto ?? null,
      ...(nombre ? { displayNameRango: nombre.rango, displayNameMarca: nombre.marca } : {}),
      ...(alternateJid ? { alternateJid } : {}),
    };
  }

  /**
   * Si el remitente llega como @lid y el almacén de Baileys conoce su número, devuelve ese JID de teléfono (la regla es la
   * canónica de packages/core/src/identity.ts). Sin número conocido (o si la consulta falla) devuelve null y el evento sale
   * como antes.
   */
  private async phoneJidOfLid(jid: string, alias?: string | null): Promise<string | null> {
    try {
      return await telefonoDeLid(jid, alias, (lid) => this.client.resolvePn(lid));
    } catch (error) {
      this.logger.warn({ error: String(error) }, "gateway.lid_resolve_failed");
      return null;
    }
  }

  private async handleInbound(message: IncomingMessage): Promise<void> {
    await this.core.postInbound(await this.toEvent(message));
  }

  async heartbeat(): Promise<void> {
    this.logger.info({ connected: this.client.isConnected, qrPending: this.client.qrCode.length > 0 }, "gateway.heartbeat_state");
    await this.core.postHealth("heartbeat", {
      version: "0.1.0",
      connected: this.client.isConnected,
      qrPending: this.qr.length > 0,
    });
    await this.vault.snapshot().catch((error) => {
      this.logger.warn({ error: String(error) }, "gateway.session_snapshot_failed");
    });
  }

  async pollCommands(): Promise<void> {
    if (this.polling || !this.client.isConnected) return;
    this.polling = true;
    try {
      const commands = await this.core.claimCommands(10);
      for (const command of commands) {
        await this.processCommand(command);
      }
    } finally {
      this.polling = false;
    }
  }

  /** Estado operativo para las sondas y las métricas (A8): sin datos de contactos ni textos. */
  estadoOperativo(): {
    conectado: boolean;
    pausadoPorWhatsApp: boolean;
    enviosHoy: number;
    topeDiario: number;
    contadores: Record<string, number>;
  } {
    return {
      conectado: this.client.isConnected,
      pausadoPorWhatsApp: this.sendGuard.estaPausado(),
      enviosHoy: this.sendGuard.enviosDeHoy(),
      topeDiario: this.sendGuard.topeDiarioConfigurado,
      contadores: this.metricas.instantanea(),
    };
  }

  private async processCommand(command: GatewayCommand): Promise<void> {
    let result: AckResult;
    const limite = this.sendGuard.motivoLimite();
    if (limite) {
      // Sin envío: el relay del núcleo lo reintenta con backoff (RATE_LIMITED es reintentable).
      result = { status: "not_sent", code: CODIGO_LIMITE, message: limite.slice(0, 300) };
    } else {
      await new Promise((resolve) => setTimeout(resolve, this.sendGuard.retardoAntesDeEnviar()));
      try {
        const { providerMessageId } = await this.client.sendMessage(command.jid, command.text);
        this.sendGuard.registrarEnvio();
        result = { status: "sent", providerMessageId };
      } catch (error) {
        this.sendGuard.registrarEnvio();
        if (this.sendGuard.registrarRespuestaWhatsApp(codigoHttpDeError(error))) {
          this.metricas.incrementar("whatsapp.pausas");
          this.logger.warn({ whatsappStatus: codigoHttpDeError(error) }, "gateway.sends_paused");
        }
        result = clasificarErrorDeEnvio(error);
      }
    }
    this.metricas.incrementar(`envios.${result.status}`);
    if (result.status === "not_sent") this.metricas.incrementar(`envios.no_enviado.${result.code}`);
    try {
      await this.core.ackCommand(command.id, result);
    } catch (error) {
      this.logger.warn({ commandId: command.id, error: String(error) }, "gateway.ack_failed");
    }
  }


  run(): void {
    this.history.start();
    void this.client.start().catch((error) => {
      this.logger.error({ error: String(error) }, "gateway.socket_start_failed");
    });
    void this.heartbeat();
    void this.pollCommands();
    setInterval(() => void this.heartbeat().catch(() => undefined), this.config.heartbeatIntervalMs);
    setInterval(() => void this.pollCommands().catch(() => undefined), this.config.pollIntervalMs);
  }
}
