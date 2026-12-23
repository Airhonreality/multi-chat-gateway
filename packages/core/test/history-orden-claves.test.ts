import { describe, expect, it, vi } from "vitest";
import type { HistoryEventV2 } from "@agency/contracts";
import { ingestHistoryEvent, reorderConversationHistory } from "../src";
import { channelIdentityId } from "../src/identity";
import { CHANNEL, FixedClock, ORG, SequentialIds, T0, emptyPorts, newConversation } from "./fakes";

const JID = "34600000002";
const HOUR = 3_600_000;
const at = (horas: number) => new Date(T0.getTime() + horas * HOUR);
/** Contenido grande a propósito: si el cierre de lote lo cargara, el coste se notaría en el tamaño de lo leído. */
const CONTENIDO_GRANDE = "x".repeat(60_000); // tope del contrato: 65.536 caracteres por texto

function evento(providerMessageId: string, horas: number): HistoryEventV2 {
  return {
    schemaVersion: 2,
    organizationId: ORG,
    channelId: CHANNEL,
    provider: "baileys-gateway",
    providerMessageId,
    chatJid: JID,
    chatKind: "individual",
    chatDisplayName: "Lucía Martínez",
    direction: "inbound",
    senderJid: null,
    senderDisplayName: null,
    occurredAt: at(horas).toISOString(),
    quotedProviderMessageId: null,
    editedAt: null,
    deletedAt: null,
    content: { type: "text", text: CONTENIDO_GRANDE },
    origin: "history",
  };
}

describe("cierre de lote: el orden se reconstruye sin cargar el contenido del chat", () => {
  it("reordena leyendo solo las claves de orden, no las filas completas del chat", async () => {
    const ports = emptyPorts();
    await ports.conversations.save(newConversation({ identityId: channelIdentityId(ORG, JID), lastSeq: 0, version: 0 }));
    const deps = { ...ports, clock: new FixedClock(T0), ids: new SequentialIds() };
    // Llegan en orden inverso: el seq de la ingesta queda al revés y el cierre tiene que reordenar.
    for (const [pmid, horas] of [["H-3", -1], ["H-2", -2], ["H-1", -3]] as const) {
      const ingesta = await ingestHistoryEvent({ event: evento(pmid, horas), organizationId: ORG, channelId: CHANNEL, signatureVerified: true }, deps);
      expect(ingesta.ok).toBe(true);
    }
    const convId = (await ports.conversations.findByChannelIdentity(CHANNEL, channelIdentityId(ORG, JID)))!.id;
    // Estado con el orden invertido (como un chat importado antes de R2): se intercambian los seq de H-1 y H-3.
    const porPmid = new Map([...ports.messages.items.values()].map((m) => [m.providerMessageId, m]));
    await ports.historyMessages!.assignSeqs(convId, ORG, [
      { id: porPmid.get("H-1")!.id, seq: porPmid.get("H-3")!.seq },
      { id: porPmid.get("H-3")!.id, seq: porPmid.get("H-1")!.seq },
    ]);

    // Si el cierre lee el chat completo (findByConversation), esta prueba falla.
    const lecturaCompleta = vi
      .spyOn(ports.messages, "findByConversation")
      .mockRejectedValue(new Error("el cierre de lote leyó el chat completo"));
    const res = await reorderConversationHistory({ organizationId: ORG, conversationId: convId }, deps);

    expect(lecturaCompleta).not.toHaveBeenCalled();
    expect(res.ok && res.value.messageCount).toBe(3);
    expect(res.ok && res.value.reassigned).toBe(2);
    const delChat = [...ports.messages.items.values()].filter((m) => m.conversationId === convId);
    const enOrden = delChat.sort((a, b) => a.seq - b.seq).map((m) => m.providerMessageId);
    expect(enOrden).toEqual(["H-1", "H-2", "H-3"]);
  });
});
