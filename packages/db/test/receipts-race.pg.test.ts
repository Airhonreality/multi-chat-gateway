import { expect, it } from "vitest";
import { applyDeliveryStatus, ok, relayOutbox, type ChannelPort } from "@agency/core";
import { DevSecretsPort } from "@agency/mock";
import { createLiveContainer } from "../src/live-container";
import { createConversation } from "./helpers";
import { describePg, createPgTestDatabase } from "./pg-helpers";
import { queueMessageForRace, receiptRaceScenarios } from "./receipts-race-contract";

/* E6 §12: carrera de recibos sobre Postgres real (base temporal migrada desde cero). */

receiptRaceScenarios(
  "Postgres real + RLS",
  async () => {
    const pgt = await createPgTestDatabase();
    return { client: pgt.client, close: () => pgt.dispose() };
  },
  describePg,
);

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const at = (minutes: number) => new Date(Date.UTC(2030, 0, 1, 10, minutes));

describePg("recibos concurrentes con el relay (Postgres real)", () => {
  it("varios webhooks en paralelo con el relay: todos los mensajes terminan en delivered y sin pendientes", async () => {
    const pgt = await createPgTestDatabase();
    try {
      const conv = await createConversation(pgt.client);
      const c = await createLiveContainer({ pglite: pgt.client, secrets: new DevSecretsPort() });
      const messages = [];
      for (let i = 0; i < 12; i++) {
        messages.push(await queueMessageForRace(c, conv.orgId, conv.conversationId, `Mensaje ${i}`, i + 1));
      }
      const wamidOf = (clientRef: string) => `wamid.${clientRef}`;
      // El canal tarda unos milisegundos; los webhooks llegan en cualquier momento de ese intervalo.
      const channel = {
        id: "simulated",
        send: async (msg: { clientRef: string }) => {
          await delay(Math.random() * 15);
          return ok({ providerMessageId: wamidOf(msg.clientRef) });
        },
      } as unknown as ChannelPort;
      const webhooks = messages.map(async (m) => {
        await delay(Math.random() * 20);
        const res = await applyDeliveryStatus(
          { organizationId: conv.orgId, providerMessageId: wamidOf(m.clientRef), status: "delivered", occurredAt: at(1), errorCode: null },
          c,
        );
        expect(res.ok).toBe(true);
      });
      const [relay] = await Promise.all([relayOutbox({ workerId: "race", limit: 50 }, { ...c, channel }), ...webhooks]);
      expect(relay.ok && relay.value.sent).toBe(messages.length);

      for (const m of messages) {
        const stored = await c.messages.findById(m.id, conv.orgId);
        expect(stored).toMatchObject({ status: "delivered", providerMessageId: wamidOf(m.clientRef) });
        expect(await c.receipts.takePending(conv.orgId, wamidOf(m.clientRef))).toEqual([]);
      }
      await c.close();
    } finally {
      await pgt.dispose();
    }
  }, 120_000);
});
