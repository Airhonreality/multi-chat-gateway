import { describe, expect, it } from "vitest";
import { dispatchMessage, relayOutbox } from "@agency/core";
import {
  CONVERSATIONS,
  MockContainer,
  attachMockJobHandlers,
  buildSimulatedInbound,
  conversationChannel,
  inboundEventId,
  inboundReconcileJob,
  InProcessJobPort,
  InProcessRealtime,
  NOT_IMPLEMENTED_STATUS,
  aiPipelineJob,
  processInboundJob,
  sourceSyncJob,
} from "../src";
import type { RealtimeEventV1 } from "@agency/contracts";

async function setup(scenario: "ninguno" | "envio-fallido" = "ninguno") {
  const container = new MockContainer({ scenario });
  await container.seedFixtures();
  const conv = CONVERSATIONS[0]!;
  const stored = await container.conversations.findById(conv.id, conv.organizationId);
  if (!stored) throw new Error("fixture sin conversación");
  // El reloj se sitúa justo tras el último inbound: la ventana de 24 h queda abierta.
  container.clock.set(new Date(stored.lastInboundAt!.getTime() + 60_000));
  return { container, conv: stored };
}

async function inbound(container: MockContainer, conv: { id: string; organizationId: string; channelId: string; contactId: string | null }, providerEventId: string, text = "¿Tienen plazo?") {
  const contact = await container.contacts.findById(conv.contactId!, conv.organizationId);
  return buildSimulatedInbound(
    { organizationId: conv.organizationId, channelId: conv.channelId },
    {
      providerEventId,
      text,
      occurredAt: new Date("2024-01-01T00:00:00Z"),
      displayName: "Cliente",
      externalContactId: contact!.phoneE164!,
    },
  );
}

async function inboundCount(container: MockContainer, conversationId: string) {
  const conv = CONVERSATIONS[0]!;
  const msgs = await container.messages.findByConversation(conversationId, conv.organizationId);
  return msgs.filter((m) => m.direction === "inbound").length;
}

describe("E6 · reenvío del mismo evento produce un solo mensaje", () => {
  it("dos entregas del mismo providerEventId crean un único mensaje y el segundo se marca duplicado", async () => {
    const { container, conv } = await setup();
    const before = await inboundCount(container, conv.id);
    const event = await inbound(container, conv, "wamid.reenvio-1");

    const first = await processInboundJob(container, { conversationKey: "k", event });
    const second = await processInboundJob(container, { conversationKey: "k", event });

    expect(first.isDuplicate).toBe(false);
    expect(second.isDuplicate).toBe(true);
    expect(await inboundCount(container, conv.id)).toBe(before + 1);
  });

  it("el mismo evento entregado por el JobPort dos veces tampoco duplica", async () => {
    const { container, conv } = await setup();
    const before = await inboundCount(container, conv.id);
    const event = await inbound(container, conv, "wamid.reenvio-2");
    attachMockJobHandlers(container.jobs as InProcessJobPort, container);
    const job = { id: inboundEventId(event), name: "inbound.received", data: { conversationKey: "k", event } };

    await container.jobs.emit(job);
    await container.jobs.emit(job);

    expect(await inboundCount(container, conv.id)).toBe(before + 1);
  });
});

describe("E6 · latencia del mensaje entrante simulado en modo mock", () => {
  it("el mensaje aparece en la conversación y se publica en realtime en menos de 1 s", async () => {
    const { container, conv } = await setup();
    const published: RealtimeEventV1[] = [];
    (container.realtime as InProcessRealtime).subscribe(conversationChannel(conv.id), (e) => published.push(e));
    const event = await inbound(container, conv, "wamid.latencia-1");
    attachMockJobHandlers(container.jobs as InProcessJobPort, container);

    const started = performance.now();
    await container.jobs.emit({ id: inboundEventId(event), name: "inbound.received", data: { conversationKey: "k", event } });
    const elapsed = performance.now() - started;

    expect(elapsed).toBeLessThan(1_000);
    expect(published.map((e) => e.type)).toContain("message.created");
    const created = published.find((e) => e.type === "message.created");
    expect(created?.seq).toBeTypeOf("number");
  });
});

describe("E6 · reconciliación del evento no procesado", () => {
  it("un evento persistido sin procesar se completa una sola vez", async () => {
    const { container, conv } = await setup();
    const before = await inboundCount(container, conv.id);
    const event = await inbound(container, conv, "wamid.reconcilia-1");
    // Simula un fallo entre persistir el evento crudo y crear el mensaje.
    await container.inboundEvents.insertIdempotent({
      organizationId: event.organizationId,
      channelId: event.channelId,
      providerEventId: event.providerEventId,
      payloadRaw: event,
      signatureVerified: true,
      processedAt: null,
    });
    await new Promise((r) => setTimeout(r, 5));

    const firstPass = await inboundReconcileJob(container, 0);
    const secondPass = await inboundReconcileJob(container, 0);

    expect(firstPass.reprocessed).toBe(1);
    expect(secondPass.reprocessed).toBe(0);
    expect(await inboundCount(container, conv.id)).toBe(before + 1);
  });
});

describe("E6 · reintentos del relay con el reloj del contenedor", () => {
  it("un error transitorio persistente agota los intentos y deja el mensaje failed y el outbox dead", async () => {
    const { container, conv } = await setup();
    container.channel.setFailRate(1); // todo envío es transitorio
    const queued = await dispatchMessage(
      {
        organizationId: conv.organizationId,
        conversationId: conv.id,
        intent: { kind: "text", text: "Plazo confirmado" },
        actor: "human",
        expectedVersion: null,
        actorMembershipId: null,
      },
      container,
    );
    if (!queued.ok || queued.value.messageId === null) throw new Error("no se encoló");

    // Primer intento inmediato; el segundo no se reclama hasta que venza el backoff.
    await relayOutbox({ workerId: "t", limit: 10 }, { ...container, channel: container.channel, retry: undefined });
    const early = await relayOutbox({ workerId: "t", limit: 10 }, { ...container, channel: container.channel });
    expect(early.ok && early.value.claimed).toBe(0);

    for (let i = 0; i < 20; i++) {
      container.clock.advance(15 * 60_000); // más que el tope del backoff
      await relayOutbox({ workerId: "t", limit: 10 }, { ...container, channel: container.channel });
    }

    const message = await container.messages.findById(queued.value.messageId, conv.organizationId);
    expect(message).toMatchObject({ status: "failed", error: { code: "TRANSIENT" } });
    const items = await container.outbox.claimPending(10, "t", 60);
    expect(items).toHaveLength(0);
  });
});

describe("E6 · stubs explícitos de source-sync y ai-pipeline", () => {
  it("source-sync no sincroniza y lo declara", () => {
    expect(sourceSyncJob("src-1")).toEqual({ status: NOT_IMPLEMENTED_STATUS, sourceId: "src-1", synced: 0 });
  });

  it("ai-pipeline no despacha nada hasta E9", () => {
    expect(aiPipelineJob("run-1")).toEqual({ status: NOT_IMPLEMENTED_STATUS, runId: "run-1", dispatched: false });
  });
});
