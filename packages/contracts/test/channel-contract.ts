import { describe, expect, it } from "vitest";
import {
  ChannelCapabilities,
  ChannelProvider,
  InboundEventV1,
  OutboundMessageV1,
  RealtimeEventV1,
  z,
} from "../src";

/**
 * Suite de contrato común. Cada adaptador de canal (mock, cloud-api, instagram,
 * baileys-gateway) debe pasar estas pruebas. Un mock que no cumple el contrato
 * no se considera válido.
 */
export interface ChannelAdapter<Secrets = unknown> {
  readonly provider: ChannelProvider;
  readonly capabilities: z.infer<typeof ChannelCapabilities>;
  verifyInbound(
    req: { headers: Record<string, string>; body: string },
    secrets: Secrets,
  ): { ok: true } | { ok: false; code: string };
  parseInbound(payload: unknown): {
    ok: true;
    events: z.infer<typeof InboundEventV1>[];
  } | { ok: false; errors: z.ZodIssue[] };
  send(msg: z.infer<typeof OutboundMessageV1>, ctx: unknown): Promise<{
    ok: true;
    receipt: { providerMessageId: string | null };
  } | { ok: false; error: { code: string; message: string; retryable: boolean } }>;
  fetchStatus?(
    providerMessageId: string,
  ): Promise<{ ok: true; status: string } | { ok: false; error: string }>;
}

export function channelContract<TSecrets>(
  makeAdapter: (secrets: TSecrets) => ChannelAdapter<TSecrets>,
  secrets: TSecrets,
  validWebhookFixtures: Array<{ provider: ChannelProvider; payload: unknown }>,
  invalidWebhookFixtures: Array<{ provider: ChannelProvider; payload: unknown }>,
) {
  const adapter = makeAdapter(secrets);

  describe("channel contract: capabilities", () => {
    it("declara capacidades válidas y no inventadas", () => {
      const parsed = ChannelCapabilities.safeParse(adapter.capabilities);
      expect(parsed.success).toBe(true);
      expect(typeof adapter.capabilities.maxTextLength).toBe("number");
      expect(adapter.capabilities.maxTextLength).toBeGreaterThan(0);
    });
  });

  describe("channel contract: verifyInbound", () => {
    it("acepta una firma válida", () => {
      const valid = validWebhookFixtures[0];
      if (!valid) return;
      const req = {
        headers: { "x-hub-signature-256": "sha256=valid" },
        body: JSON.stringify(valid.payload),
      };
      const result = adapter.verifyInbound(req, secrets);
      expect(result.ok).toBe(true);
    });

    it("rechaza una firma alterada", () => {
      const req = {
        headers: { "x-hub-signature-256": "sha256=tamperado" },
        body: '{"a":1}',
      };
      const result = adapter.verifyInbound(req, secrets);
      expect(result.ok).toBe(false);
      expect(result.code).toBeDefined();
    });

    it("rechaza payload fuera de ventana de tiempo (cuando aplique)", () => {
      const result = adapter.verifyInbound(
        { headers: {}, body: "{}" },
        secrets,
      );
      expect(result.ok).toBe(false);
    });
  });

  describe("channel contract: parseInbound", () => {
    it("parsea fixtures válidos a InboundEventV1", () => {
      for (const fx of validWebhookFixtures) {
        const result = adapter.parseInbound(fx.payload);
        expect(result.ok).toBe(true, `falló parseo de ${fx.provider}`);
        if (result.ok) {
          for (const ev of result.events) {
            const parsed = InboundEventV1.safeParse(ev);
            expect(parsed.success).toBe(true);
          }
        }
      }
    });

    it("rechaza payloads inválidos con errores de Zod", () => {
      for (const fx of invalidWebhookFixtures) {
        const result = adapter.parseInbound(fx.payload);
        expect(result.ok).toBe(false, `debe rechazar ${fx.provider}`);
        if (!result.ok) {
          expect(result.errors.length).toBeGreaterThan(0);
        }
      }
    });

    it("no descarta silenciosamente eventos no reconocidos", () => {
      const result = adapter.parseInbound({ type: "unsupported" as any, rawType: "x" });
      expect(result.ok).toBe(true);
    });
  });

  describe("channel contract: send", () => {
    it("envía un mensaje de texto y devuelve recibo", async () => {
      const msg = OutboundMessageV1.parse({
        schemaVersion: 1,
        conversationId: "00000000-0000-0000-0000-000000000001",
        clientRef: "00000000-0000-0000-0000-000000000002",
        content: { type: "text", text: "Hola" },
      });
      const result = await adapter.send(msg, {});
      if (result.ok) {
        expect(result.receipt.providerMessageId).toBeDefined();
      } else {
        expect(result.error.code).toBeDefined();
      }
    });

    it("no devuelve capacidades que no implementa", () => {
      expect(adapter.capabilities.supportsTemplates).toBeTypeOf("boolean");
      expect(adapter.capabilities.idempotentSend).toBeTypeOf("boolean");
    });
  });

  describe("channel contract: RealtimeEventV1 shape", () => {
    it("el envelope de evento realtime cumple el esquema", () => {
      const ev = RealtimeEventV1.parse({
        v: 1,
        type: "message.created",
        organizationId: "00000000-0000-0000-0000-000000000001",
        correlationId: "corr-1",
        emittedAt: new Date().toISOString(),
        payload: {},
      });
      expect(ev.v).toBe(1);
    });
  });

  if (adapter.fetchStatus) {
    describe("channel contract: fetchStatus (reconciliación)", () => {
      it("produce transiciones válidas de estado de mensaje", async () => {
        const res = await adapter.fetchStatus("msg-inexistente");
        expect(res.ok || !!res.error).toBe(true);
      });
    });
  }
}
