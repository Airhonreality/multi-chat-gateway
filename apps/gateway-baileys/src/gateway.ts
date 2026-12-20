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
import { esNombreReal } from "@agency/core/src/identity";
import { RANGO_FUENTE, resolverNombre, type NombreResuelto, type ObservacionNombre } from "@agency/core/src/pipeline/nombres";

type AckResult = GatewayAckBody["result"];

export class Gateway {
  qr = "";
  private polling = false;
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
    const alternateContactId = await this.phoneJidOfLid(message.jid);
    const marca = this.marcaDelEntrante(message);
    this.observarParticipante(message, marca);
    const nombre = this.nombreDelEntrante(message, alternateContactId, marca);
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
   * Unidad 2e (DP2, regla 3): en un grupo el pushName es del participante, no del grupo. Su observación (rango 1, con la
   * marca del mensaje) se guarda en la tienda para el participante. Solo los grupos: en un chat individual el pushName ya
   * viaja en el evento y el núcleo lo guarda. Sin participante, ninguna observación. Un fallo de la tienda no pierde el
   * mensaje.
   */
  private observarParticipante(message: IncomingMessage, marca: number): void {
    if (!message.jid.endsWith("@g.us")) return;
    const observacion = observacionDeMensaje({
      jid: message.jid,
      participant: message.participant,
      fromMe: false,
      pushName: message.pushName,
      marcaMs: marca,
    });
    if (!observacion) return;
    try {
      this.history.captureContacts([observacion]);
    } catch (error) {
      this.logger.warn({ error: String(error) }, "gateway.participant_name_failed");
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
    const jids = new Set([message.jid, ...(alternateContactId ? [alternateContactId] : [])]);
    for (const jid of jids) {
      let guardado: NombreResuelto | null = null;
      try {
        guardado = this.history.nombreGuardado(jid);
      } catch (error) {
        // Sin el nombre guardado el mensaje sale igual, con su pushName: una lectura fallida no puede perder el mensaje.
        this.logger.warn({ error: String(error) }, "gateway.stored_name_failed");
      }
      // Un nombre guardado sin rango (heredado, 0) no se envía: el evento solo lleva nombres con rango (agenda, chat o pushName).
      if (guardado && guardado.rango >= RANGO_FUENTE.pushName) {
        observaciones.push({ id: jid, texto: guardado.texto, fuente: guardado.fuente, marca: guardado.marca, rango: guardado.rango });
      }
    }
    return resolverNombre(observaciones);
  }

  /**
   * Si el remitente llega como @lid y el almacén de Baileys conoce su número, devuelve ese JID de teléfono.
   * Sin número conocido (o si la consulta falla) devuelve null y el evento sale como antes.
   */
  private async phoneJidOfLid(jid: string): Promise<string | null> {
    if (!jid.endsWith("@lid")) return null;
    try {
      const pn = await this.client.resolvePn(jid);
      return pn && pn.endsWith("@s.whatsapp.net") ? pn : null;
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

  private async processCommand(command: GatewayCommand): Promise<void> {
    let result: AckResult;
    try {
      const { providerMessageId } = await this.client.sendMessage(command.jid, command.text);
      result = { status: "sent", providerMessageId };
    } catch (error) {
      result = this.classifyError(error);
    }
    try {
      await this.core.ackCommand(command.id, result);
    } catch (error) {
      this.logger.warn({ commandId: command.id, error: String(error) }, "gateway.ack_failed");
    }
  }

  private classifyError(error: unknown): AckResult {
    const message = error instanceof Error ? error.message : String(error);
    const lower = message.toLowerCase();
    if (lower.includes("invalid") || lower.includes("not registered") || lower.includes("403")) {
      return { status: "not_sent", code: "INVALID_RECIPIENT" as const, message: "destinatario no válido" };
    }
    return { status: "unknown", code: "SEND_ERROR" as const };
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
