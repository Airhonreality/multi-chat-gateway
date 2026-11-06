import { describe, expect, it } from "vitest";
import { createHmac } from "node:crypto";
import { channelContract } from "@agency/contracts/test/channel-contract";
import type { ChannelProvider } from "@agency/contracts";
import { SimulatedChannel } from "../src/channel";
import { MockContainer } from "../src/container";
import { CHANNELS } from "../src/fixtures";
import type { MockScenario } from "../src/scenarios";

const secrets: Record<string, unknown> = {};

// Firma HMAC-SHA256 real del cuerpo con un secreto de prueba del mock (formato de Meta).
const MOCK_SIGNING_SECRET = "secreto-de-prueba-mock";
const signRequest = (body: string) => "sha256=" + createHmac("sha256", MOCK_SIGNING_SECRET).update(body).digest("hex");

const validFixtures = CHANNELS.map((ch) => ({
  provider: ch.provider as ChannelProvider,
  payload: {
    schemaVersion: 1,
    organizationId: ch.organizationId,
    channelId: ch.id,
    provider: ch.provider,
    providerEventId: `evt-${ch.id}`,
    providerMessageId: `msg-${ch.id}`,
    externalContactId: "+34600000000",
    contactDisplayName: "Cliente prueba",
    occurredAt: new Date().toISOString(),
    direction: "inbound",
    content: { type: "text", text: "Hola" },
  },
}));

const invalidFixtures = [
  {
    provider: "cloud-api" as const,
    payload: { schemaVersion: 9, organizationId: "no-uuid" },
  },
  {
    provider: "simulated" as const,
    payload: { schemaVersion: 1, providerEventId: "" },
  },
];

// Canal por defecto del mock (camino feliz).
channelContract(
  () => new SimulatedChannel({ capabilities: CHANNELS[0]!.capabilities as never }),
  secrets,
  validFixtures,
  invalidFixtures,
  signRequest,
);

// Los canales que producen los escenarios de fallo también deben cumplir el contrato.
const CHANNEL_SCENARIOS: MockScenario[] = ["envio-fallido", "envio-desconocido", "ventana-cerrada"];
for (const scenario of CHANNEL_SCENARIOS) {
  describe(`contrato con escenario ${scenario}`, () => {
    const container = new MockContainer({ scenario });
    channelContract(() => container.channel, secrets, validFixtures, invalidFixtures, signRequest);
  });
}

describe("simulated channel: error rates", () => {
  const ctx = { organizationId: "org", conversationId: "conv", actor: "human" as const };
  const msg = {
    schemaVersion: 1 as const,
    conversationId: "00000000-0000-4000-8000-000000000001",
    clientRef: "00000000-0000-4000-8000-000000000002",
    content: { type: "text" as const, text: "Hola" },
  };

  it("simula error transitorio con failRate", async () => {
    const ch = new SimulatedChannel({
      capabilities: CHANNELS[0]!.capabilities as never,
      failRate: 1,
    });
    const res = await ch.send(msg, ctx);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.code).toBe("TRANSIENT");
  });

  it("simula resultado desconocido con unknownRate", async () => {
    const ch = new SimulatedChannel({
      capabilities: CHANNELS[0]!.capabilities as never,
      unknownRate: 1,
    });
    const res = await ch.send(msg, ctx);
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.value.providerMessageId).toBeNull();
  });
});
