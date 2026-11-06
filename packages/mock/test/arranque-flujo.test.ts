import { describe, expect, it } from "vitest";
import {
  ingestInbound,
  dispatchMessage,
  relayOutbox,
  setAutomode,
} from "@agency/core";
import { bootMock } from "../src/boot";
import { CHANNELS, CONTACTS, CONVERSATIONS, ORG_CARPINTERIA } from "../src/fixtures";

const ENV = {
  NODE_ENV: "test",
  DATA_MODE: "mock",
  CHANNEL_MODE: "simulated",
  APP_URL: "http://localhost:3000",
};

/**
 * Prueba de arranque: DATA_MODE=mock, sin Docker ni red. Recorre el flujo de la bandeja:
 * recibir un mensaje, responder desde el operador, ver el estado de entrega.
 */
describe("arranque en DATA_MODE=mock: recibir -> responder -> ver estado", () => {
  it("el contenedor arranca con el camino feliz y la bandeja tiene conversaciones", async () => {
    const container = await bootMock({ env: ENV });
    expect(container.scenario).toBe("ninguno");
    const list = await container.conversations.listByOrganization(ORG_CARPINTERIA.id);
    expect(list).toHaveLength(CONVERSATIONS.length);
  });

  it("un mensaje entrante aparece como nuevo mensaje de la conversación y se ve en la lista", async () => {
    const container = await bootMock({ env: ENV });
    const conv = CONVERSATIONS[1]!; // Carlos Ruiz, modo HUMAN
    const before = await container.messages.findByConversation(conv.id, ORG_CARPINTERIA.id);

    const res = await ingestInbound(
      {
        organizationId: ORG_CARPINTERIA.id,
        channelId: CHANNELS[0]!.id,
        signatureVerified: true,
        event: {
          schemaVersion: 1,
          organizationId: ORG_CARPINTERIA.id,
          channelId: CHANNELS[0]!.id,
          provider: "cloud-api",
          providerEventId: "wamid.arranque.1",
          providerMessageId: "wamid.arranque.1",
          // id externo del proveedor (teléfono); el caso de uso deriva el identityId estable.
          externalContactId: CONTACTS.find((c) => c.id === conv.contactId)!.phoneE164 ?? conv.contactId!,
          contactDisplayName: conv.contactName,
          occurredAt: container.clock.now().toISOString(),
          direction: "inbound",
          content: { type: "text", text: "¿Tienen presupuesto para la cocina?" },
        },
      },
      container,
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value).toMatchObject({ conversationId: conv.id, isDuplicate: false });

    const after = await container.messages.findByConversation(conv.id, ORG_CARPINTERIA.id);
    expect(after).toHaveLength(before.length + 1);
    expect(after.at(-1)).toMatchObject({ direction: "inbound", body: "¿Tienen presupuesto para la cocina?" });
  });

  it("el operador responde, el relay envía por el canal simulado y el mensaje pasa a sent", async () => {
    const container = await bootMock({ env: ENV });
    const conv = CONVERSATIONS[1]!;

    const dispatched = await dispatchMessage(
      {
        organizationId: ORG_CARPINTERIA.id,
        conversationId: conv.id,
        intent: { kind: "text", text: "Sí, le preparo el presupuesto hoy" },
        actor: "human",
        expectedVersion: null,
        actorMembershipId: null,
      },
      container,
    );
    expect(dispatched.ok).toBe(true);
    if (!dispatched.ok || dispatched.value.messageId === null) return;
    const messageId = dispatched.value.messageId;
    expect((await container.messages.findById(messageId, ORG_CARPINTERIA.id))?.status).toBe("queued");

    const relayed = await relayOutbox({ workerId: "arranque", limit: 10 }, container);
    expect(relayed.ok && relayed.value.sent).toBeGreaterThanOrEqual(1);

    const status = await container.messages.findById(messageId, ORG_CARPINTERIA.id);
    expect(status).toMatchObject({ status: "sent" });
    expect(status?.providerMessageId).toMatch(/^sim-msg-/);
  });

  it("activar la IA en una conversación HUMAN es una acción explícita y avanza la versión", async () => {
    const container = await bootMock({ env: ENV });
    const conv = CONVERSATIONS[1]!;
    const res = await setAutomode(
      {
        organizationId: ORG_CARPINTERIA.id,
        conversationId: conv.id,
        automode: "AI_ON",
        reason: null,
        actorMembershipId: null,
        expectedVersion: conv.version,
      },
      container,
    );
    expect(res).toMatchObject({ ok: true, value: { automode: "AI_ON", version: conv.version + 1 } });
  });

  it("bootMock rechaza DATA_MODE=live y un escenario desconocido", async () => {
    await expect(
      bootMock({ env: { ...ENV, DATA_MODE: "live", DATABASE_URL: "x", ENCRYPTION_MASTER_KEY: "x", AUTH_SECRET: "x", INNGEST_SIGNING_KEY: "x", INNGEST_EVENT_KEY: "x", ABLY_API_KEY: "x", ABLY_PUBLIC_KEY: "x", ABLY_SECRET: "x" } }),
    ).rejects.toThrow();
    await expect(bootMock({ env: ENV, scenario: "nope" })).rejects.toThrow(/escenario desconocido/);
  });
});
