import { describe, expect, it } from "vitest";
import { assignConversation, ingestInbound, setAutomode } from "../src";
import { channelIdentityId } from "../src/identity";
import {
  CHANNEL,
  FixedClock,
  MEMBERSHIP,
  ORG,
  OTHER_ORG,
  SequentialIds,
  emptyPorts,
  inboundEvent,
  newConversation,
} from "./fakes";

const JID = "34600000001";

function setup(automode: "AI_ON" | "HUMAN" = "AI_ON") {
  const ports = emptyPorts();
  const conv = newConversation({ automode, version: 4 });
  void ports.conversations.save(conv);
  return { ports, conv, deps: { conversations: ports.conversations, clock: new FixedClock() } };
}

describe("assignConversation: asignar mientras entra un mensaje (D97)", () => {
  it("la asignación no pierde la no leída, el seq ni la versión que el mensaje entrante acaba de escribir", async () => {
    const ports = emptyPorts();
    const conv = newConversation({ identityId: channelIdentityId(ORG, JID), version: 1, lastSeq: 2, unreadCount: 0 });
    await ports.conversations.save(conv);
    const deps = { ...ports, clock: new FixedClock(), ids: new SequentialIds() };
    const leer = ports.conversations.findById.bind(ports.conversations);
    let entro = false;
    // La asignación lee la conversación; antes de que escriba, entra un mensaje del cliente.
    ports.conversations.findById = async (id, org) => {
      const snapshot = await leer(id, org);
      if (!entro) {
        entro = true;
        await ingestInbound(
          {
            event: inboundEvent({ providerEventId: "wamid.ASG1", providerMessageId: "wamid.ASG1" }),
            organizationId: ORG,
            channelId: CHANNEL,
            signatureVerified: true,
          },
          deps,
        );
      }
      return snapshot;
    };

    const res = await assignConversation(
      { organizationId: ORG, conversationId: conv.id, membershipId: MEMBERSHIP },
      { conversations: ports.conversations },
    );
    expect(res.ok).toBe(true);
    expect(await leer(conv.id, ORG)).toMatchObject({
      assigneeMembershipId: MEMBERSHIP,
      unreadCount: 1,
      lastSeq: 3,
      version: 2,
    });
  });
});

describe("setAutomode: activar y desactivar IA", () => {
  it("pasa a HUMAN, registra el motivo y avanza la versión", async () => {
    const { ports, conv, deps } = setup("AI_ON");
    const res = await setAutomode(
      { organizationId: ORG, conversationId: conv.id, automode: "HUMAN", reason: "  Cliente pide humano ", actorMembershipId: MEMBERSHIP, expectedVersion: 4 },
      deps,
    );
    expect(res).toEqual({ ok: true, value: { conversationId: conv.id, automode: "HUMAN", version: 5 } });
    expect(await ports.conversations.findById(conv.id, ORG)).toMatchObject({
      automode: "HUMAN",
      automodeReason: "Cliente pide humano",
      version: 5,
    });
  });

  it("vuelve a activar la IA con una acción explícita del operador", async () => {
    const { ports, conv, deps } = setup("HUMAN");
    const res = await setAutomode(
      { organizationId: ORG, conversationId: conv.id, automode: "AI_ON", reason: null, actorMembershipId: MEMBERSHIP, expectedVersion: null },
      deps,
    );
    expect(res.ok).toBe(true);
    expect(await ports.conversations.findById(conv.id, ORG)).toMatchObject({ automode: "AI_ON", automodeReason: null });
  });

  it("rechaza el cambio si la versión que vio el operador ya no es la actual (CONCURRENT_UPDATE)", async () => {
    const { ports, conv, deps } = setup("AI_ON");
    const res = await setAutomode(
      { organizationId: ORG, conversationId: conv.id, automode: "HUMAN", reason: null, actorMembershipId: MEMBERSHIP, expectedVersion: 3 },
      deps,
    );
    expect(res).toMatchObject({ ok: false, error: { code: "CONCURRENT_UPDATE" } });
    expect(await ports.conversations.findById(conv.id, ORG)).toMatchObject({ automode: "AI_ON", version: 4 });
  });

  it("rechaza pedir el mismo modo que ya tiene (INVALID_TRANSITION)", async () => {
    const { conv, deps } = setup("HUMAN");
    const res = await setAutomode(
      { organizationId: ORG, conversationId: conv.id, automode: "HUMAN", reason: null, actorMembershipId: MEMBERSHIP, expectedVersion: null },
      deps,
    );
    expect(res).toMatchObject({ ok: false, error: { code: "INVALID_TRANSITION" } });
  });

  it("dos cambios simultáneos con la misma versión: exactamente uno gana y el otro es CONCURRENT_UPDATE", async () => {
    const { ports, conv, deps } = setup("AI_ON");
    const input = { organizationId: ORG, conversationId: conv.id, automode: "HUMAN" as const, reason: null, actorMembershipId: MEMBERSHIP, expectedVersion: 4 };
    const [a, b] = await Promise.all([setAutomode(input, deps), setAutomode({ ...input, reason: "B" }, deps)]);
    const results = [a, b];
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => !r.ok && r.error.code === "CONCURRENT_UPDATE")).toHaveLength(1);
    expect(await ports.conversations.findById(conv.id, ORG)).toMatchObject({ automode: "HUMAN", version: 5 });
  });

  it("sin versión fijada, un cambio que compite se reintenta contra la versión actual", async () => {
    const { ports, conv, deps } = setup("AI_ON");
    // Otro escritor avanza la versión entre la lectura y el CAS (con la operación de seq, que es la que la mueve): el
    // caso de uso relee y gana.
    const original = ports.conversations.setAutomodeIfVersion.bind(ports.conversations);
    let interfered = false;
    ports.conversations.setAutomodeIfVersion = async (...args) => {
      if (!interfered) {
        interfered = true;
        await ports.conversations.incrementSeqAndVersion(conv.id, ORG, conv.version, null);
      }
      return original(...args);
    };
    const res = await setAutomode(
      { organizationId: ORG, conversationId: conv.id, automode: "HUMAN", reason: null, actorMembershipId: MEMBERSHIP, expectedVersion: null },
      deps,
    );
    expect(res).toEqual({ ok: true, value: { conversationId: conv.id, automode: "HUMAN", version: 6 } });
  });

  it("no encuentra la conversación de otra organización (NOT_FOUND)", async () => {
    const { conv, deps } = setup("AI_ON");
    const res = await setAutomode(
      { organizationId: OTHER_ORG, conversationId: conv.id, automode: "HUMAN", reason: null, actorMembershipId: MEMBERSHIP, expectedVersion: null },
      deps,
    );
    expect(res).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
  });
});

describe("assignConversation: asignar a un operador", () => {
  it("asigna y quita la asignación sin cambiar el modo ni la versión", async () => {
    const { ports, conv, deps } = setup("AI_ON");
    const assigned = await assignConversation({ organizationId: ORG, conversationId: conv.id, membershipId: MEMBERSHIP }, deps);
    expect(assigned.ok).toBe(true);
    expect(await ports.conversations.findById(conv.id, ORG)).toMatchObject({ assigneeMembershipId: MEMBERSHIP, automode: "AI_ON", version: 4 });

    await assignConversation({ organizationId: ORG, conversationId: conv.id, membershipId: null }, deps);
    expect(await ports.conversations.findById(conv.id, ORG)).toMatchObject({ assigneeMembershipId: null });
  });

  it("una conversación ajena no se asigna", async () => {
    const { conv, deps } = setup("AI_ON");
    const res = await assignConversation({ organizationId: OTHER_ORG, conversationId: conv.id, membershipId: MEMBERSHIP }, deps);
    expect(res).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
  });
});
