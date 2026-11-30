import { signGatewayRequest, GATEWAY_PATHS } from "@agency/channel-baileys-client";
import type {
  GatewayAckBody,
  GatewayCommand,
  GatewayHealthType,
} from "@agency/channel-baileys-client";
import type { InboundEventV1 } from "@agency/contracts";

/**
 * Cliente HTTP del gateway hacia el núcleo. Todas las peticiones van firmadas con HMAC-SHA256
 * (mismo contrato que verifica `authenticateGateway` en el núcleo).
 */
export class CoreClient {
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
    const response = await fetch(`${this.baseUrl}${path}`, { method, headers, body: bodyStr });
    if (!response.ok) throw new Error(`core ${method} ${path} -> ${response.status}`);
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
    await this.fetchJson(GATEWAY_PATHS.events, { method: "POST", body: envelope });
  }

  async postInbound(event: InboundEventV1): Promise<void> {
    const envelope = { kind: "inbound", event };
    await this.fetchJson(GATEWAY_PATHS.events, { method: "POST", body: envelope });
  }
}
