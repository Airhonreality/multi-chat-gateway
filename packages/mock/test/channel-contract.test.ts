import { describe, expect, it } from "vitest";
import { channelContract } from "@agency/contracts/test/channel-contract";
import { SimulatedChannel } from "../src/channel";
import { CHANNELS } from "../src/fixtures";

const secrets: Record<string, unknown> = {};

const validFixtures = CHANNELS.map((ch) => ({
  provider: ch.provider as import("@agency/contracts").ChannelProvider,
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

channelContract(
  () => new SimulatedChannel({
    capabilities: CHANNELS[0].capabilities as import("@agency/contracts").ChannelCapabilities,
  }),
  secrets,
  validFixtures,
  invalidFixtures,
);

describe("simulated channel: error rates", () => {
  it("simula error transitorio con failRate", async () => {
    const ch = new SimulatedChannel({
      capabilities: CHANNELS[0].capabilities as import("@agency/contracts").ChannelCapabilities,
      failRate: 1,
    });
    const res = await ch.send(
      {
        schemaVersion: 1,
        conversationId: "00000000-0000-4000-8000-000000000001",
        clientRef: "00000000-0000-4000-8000-000000000002",
        content: { type: "text", text: "Hola" },
      },
      { organizationId: "org", conversationId: "conv", actor: "human" },
    );
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.code).toBe("TRANSIENT");
  });

  it("simula resultado desconocido con unknownRate", async () => {
    const ch = new SimulatedChannel({
      capabilities: CHANNELS[0].capabilities as import("@agency/contracts").ChannelCapabilities,
      unknownRate: 1,
    });
    const res = await ch.send(
      {
        schemaVersion: 1,
        conversationId: "00000000-0000-4000-8000-000000000001",
        clientRef: "00000000-0000-4000-8000-000000000002",
        content: { type: "text", text: "Hola" },
      },
      { organizationId: "org", conversationId: "conv", actor: "human" },
    );
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.value.providerMessageId).toBeNull();
  });
});
