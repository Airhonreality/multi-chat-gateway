import type { RealtimePort } from "@agency/core";
import { RealtimeEventV1 } from "@agency/contracts";
import type { AblyClientLike } from "./client";
import { buildCapability, capabilityChannels, conversationChannel, orgInboxChannel } from "./channels";
import { AblyRealtimeError } from "./errors";

/** Límite de datos por mensaje de Ably (64 KB). Un evento mayor se rechaza antes de publicar. */
export const ABLY_MAX_MESSAGE_BYTES = 64 * 1024;

/** Vida del token de cliente: 1 hora, la misma que el token simulado de SSE. */
export const TOKEN_TTL_MS = 3_600_000;

export interface TokenPrincipal {
  organizationId: string;
  /** Conversaciones del canal `conv:{id}` a las que el cliente puede suscribirse. */
  conversationIds?: readonly string[];
}

export interface IssuedTokenRequest {
  /** TokenRequest firmado por Ably. Lo recibe el cliente (`authCallback`); no contiene la clave. */
  tokenRequest: unknown;
  channels: string[];
  expiresAt: string;
}

/**
 * Adaptador de realtime sobre Ably (docs/03-mensajeria.md §6). Implementa `RealtimePort`:
 * publica `RealtimeEventV1` en `org:{id}:inbox` o `conv:{id}` (el nombre del mensaje Ably es el
 * `type` del evento) y emite TokenRequests con capacidad `subscribe` restringida.
 *
 * El adaptador no lee variables de entorno ni crea conexiones: el cliente se inyecta.
 */
export class AblyRealtimeAdapter implements RealtimePort {
  constructor(
    private readonly client: AblyClientLike,
    private readonly options: { ttlMs?: number; now?: () => Date } = {},
  ) {}

  async publish(channel: string, event: RealtimeEventV1): Promise<void> {
    const parsed = RealtimeEventV1.safeParse(event);
    if (!parsed.success) {
      // Solo los nombres de campo: los valores del evento pueden ser datos de cliente.
      const fields = parsed.error.issues.map((issue) => issue.path.join(".")).join(", ");
      throw new AblyRealtimeError("INVALID_EVENT", `Evento de realtime inválido (campos: ${fields})`);
    }
    assertChannelMatchesEvent(channel, parsed.data);

    const data = JSON.stringify(parsed.data);
    if (Buffer.byteLength(data, "utf8") > ABLY_MAX_MESSAGE_BYTES) {
      throw new AblyRealtimeError("PAYLOAD_TOO_LARGE", "El evento supera el tamaño máximo de un mensaje de Ably");
    }

    try {
      await this.client.publish(channel, parsed.data.type, parsed.data);
    } catch {
      // Se descarta el error del proveedor: puede citar detalles de la petición.
      throw new AblyRealtimeError("PUBLISH_FAILED", "No se pudo publicar en Ably");
    }
  }

  /**
   * Emite el TokenRequest de un cliente: `subscribe` en el inbox de la organización y en las
   * conversaciones indicadas. Quien llama debe haber comprobado que la sesión pertenece a esa
   * organización y que cada conversación le pertenece.
   */
  async createTokenRequest(principal: TokenPrincipal): Promise<IssuedTokenRequest> {
    const conversationIds = [...(principal.conversationIds ?? [])];
    let capability: string;
    try {
      capability = buildCapability({ organizationId: principal.organizationId, conversationIds });
    } catch (error) {
      throw new AblyRealtimeError("TOKEN_FAILED", error instanceof Error ? error.message : "Principal inválido");
    }
    const ttl = this.options.ttlMs ?? TOKEN_TTL_MS;
    let tokenRequest: unknown;
    try {
      tokenRequest = await this.client.createTokenRequest({ capability, ttl });
    } catch {
      throw new AblyRealtimeError("TOKEN_FAILED", "No se pudo emitir el token de Ably");
    }
    const now = this.options.now?.() ?? new Date();
    return {
      tokenRequest,
      channels: capabilityChannels({ organizationId: principal.organizationId, conversationIds }),
      expiresAt: new Date(now.getTime() + ttl).toISOString(),
    };
  }

  /**
   * Forma del puerto. No se usa en la aplicación: el endpoint pide `createTokenRequest`, que
   * acepta conversaciones. Aquí devuelve el TokenRequest serializado y solo el canal del inbox.
   */
  async issueToken(principal: {
    organizationId: string;
    membershipId?: string;
  }): Promise<{ token: string; channel: string }> {
    const issued = await this.createTokenRequest({ organizationId: principal.organizationId });
    return { token: JSON.stringify(issued.tokenRequest), channel: orgInboxChannel(principal.organizationId) };
  }
}

/** El canal debe ser el que corresponde al evento: nada de publicar en un canal ajeno. */
function assertChannelMatchesEvent(channel: string, event: RealtimeEventV1): void {
  if (channel === orgInboxChannel(event.organizationId)) return;
  if (event.conversationId !== undefined && channel === conversationChannel(event.conversationId)) return;
  throw new AblyRealtimeError("CHANNEL_NOT_ALLOWED", "El canal no corresponde a la organización o conversación del evento");
}
