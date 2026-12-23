import { describe, expect, it } from "vitest";
import type { HistoryChatState, HistoryEventV2 } from "@agency/contracts";
import { channelIdentityId, ingestHistoryEvent, registrarEstadoChat, registrarEstadosImportacion, type UseCaseResult } from "../src";
import { CHANNEL, FixedClock, ORG, SequentialIds, T0, emptyPorts } from "./fakes";

/*
 * H5 (núcleo): el estado de un chat (fijado, archivado, última actividad de WhatsApp) se guarda en su conversación, solo
 * en los campos que llegan. No cambia la hora del último mensaje, ni las no leídas, ni la versión.
 */

const JID = "34600000777@s.whatsapp.net";
const HOUR = 3_600_000;

function ok<T>(r: UseCaseResult<T>): T {
  if (!r.ok) throw new Error(`caso de uso falló: ${r.error.code}`);
  return r.value;
}

function estado(over: Partial<HistoryChatState> = {}): HistoryChatState {
  return { schemaVersion: 1, organizationId: ORG, channelId: CHANNEL, provider: "baileys-gateway", chatJid: JID, ...over };
}

function setup() {
  const ports = emptyPorts();
  const deps = { ...ports, clock: new FixedClock(T0), ids: new SequentialIds() };
  return { ports, deps };
}

async function conChatConMensaje(deps: ReturnType<typeof setup>["deps"]) {
  const event: HistoryEventV2 = {
    schemaVersion: 2,
    organizationId: ORG,
    channelId: CHANNEL,
    provider: "baileys-gateway",
    providerMessageId: "m-1",
    chatJid: JID,
    chatKind: "individual",
    chatDisplayName: "Chat de estado",
    direction: "inbound",
    senderJid: null,
    senderDisplayName: null,
    occurredAt: new Date(T0.getTime() - HOUR).toISOString(),
    quotedProviderMessageId: null,
    editedAt: null,
    deletedAt: null,
    content: { type: "text", text: "hola" },
    origin: "history",
  };
  ok(await ingestHistoryEvent({ event, organizationId: ORG, channelId: CHANNEL, signatureVerified: true }, deps));
}

describe("H5: estado de chat hacia la conversación", () => {
  it("guarda fijado, archivado y última actividad, sin tocar la hora del último mensaje ni las no leídas", async () => {
    const { ports, deps } = setup();
    await conChatConMensaje(deps);
    const conv = (await ports.conversations.findByChannelIdentity(CHANNEL, channelIdentityId(ORG, JID)))!;
    const antes = (await ports.conversations.findById(conv.id, ORG))!;

    const r = ok(await registrarEstadoChat(
      {
        organizationId: ORG,
        channelId: CHANNEL,
        state: estado({
          pinnedAt: new Date(T0.getTime() - 2 * HOUR).toISOString(),
          archived: true,
          waConversationAt: new Date(T0.getTime() - 3 * HOUR).toISOString(),
        }),
      },
      deps,
    ));
    expect(r).toEqual({ aplicado: true });
    const despues = (await ports.conversations.findById(conv.id, ORG))!;
    expect(despues.pinnedAt).toEqual(new Date(T0.getTime() - 2 * HOUR));
    expect(despues.archived).toBe(true);
    expect(despues.waConversationTimestamp).toEqual(new Date(T0.getTime() - 3 * HOUR));
    expect(despues.lastMessageAt).toEqual(antes.lastMessageAt);
    expect(despues.unreadCount).toBe(antes.unreadCount);
    expect(despues.version).toBe(antes.version);
  });

  it("una actualización parcial solo cambia el campo que llega: el archivado se conserva", async () => {
    const { ports, deps } = setup();
    await conChatConMensaje(deps);
    ok(await registrarEstadoChat({ organizationId: ORG, channelId: CHANNEL, state: estado({ archived: true }) }, deps));
    ok(await registrarEstadoChat({ organizationId: ORG, channelId: CHANNEL, state: estado({ pinnedAt: null }) }, deps));
    const conv = (await ports.conversations.findByChannelIdentity(CHANNEL, channelIdentityId(ORG, JID)))!;
    const actual = (await ports.conversations.findById(conv.id, ORG))!;
    expect(actual.archived).toBe(true);
    expect(actual.pinnedAt ?? null).toBeNull();
  });

  it("un chat sin conversación se acepta sin crear nada (aplicado: false, no es error)", async () => {
    const { ports, deps } = setup();
    const r = ok(await registrarEstadoChat({ organizationId: ORG, channelId: CHANNEL, state: estado({ archived: true }) }, deps));
    expect(r).toEqual({ aplicado: false });
    expect(ports.conversations.items.size).toBe(0);
  });

  it("un estado de otra organización o canal se rechaza", async () => {
    const { deps } = setup();
    const r = await registrarEstadoChat(
      { organizationId: ORG, channelId: "44444444-4444-4444-8444-444444444444", state: estado() },
      deps,
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe("SCOPE_MISMATCH");
  });
});

/*
 * Estado de importación por chat (historyState) por el caso de uso: la ruta del gateway ya no escribe la base por su cuenta
 * (R6). Un chat sin conversación responde updated: false; un lote conserva el orden de la entrada.
 */
describe("estado de importación de chats por el caso de uso (R6)", () => {
  it("fija el estado de importación de la conversación del chat y responde updated: true", async () => {
    const { ports, deps } = setup();
    await conChatConMensaje(deps);
    const conv = (await ports.conversations.findByChannelIdentity(CHANNEL, channelIdentityId(ORG, JID)))!;

    const r = ok(await registrarEstadosImportacion(
      { organizationId: ORG, channelId: CHANNEL, estados: [{ chatJid: JID, state: "complete" }] },
      deps,
    ));
    expect(r.resultados).toEqual([{ chatJid: JID, updated: true }]);
    const despues = (await ports.conversations.findById(conv.id, ORG)) as unknown as { historyState?: string };
    expect(despues.historyState).toBe("complete");
  });

  it("un lote responde un resultado por chat, en orden: false para el chat sin conversación", async () => {
    const { ports, deps } = setup();
    await conChatConMensaje(deps);
    const r = ok(await registrarEstadosImportacion(
      {
        organizationId: ORG,
        channelId: CHANNEL,
        estados: [
          { chatJid: "ausente@s.whatsapp.net", state: "partial" },
          { chatJid: JID, state: "importing" },
        ],
      },
      deps,
    ));
    expect(r.resultados).toEqual([
      { chatJid: "ausente@s.whatsapp.net", updated: false },
      { chatJid: JID, updated: true },
    ]);
    const conv = (await ports.conversations.findByChannelIdentity(CHANNEL, channelIdentityId(ORG, JID)))!;
    expect(((await ports.conversations.findById(conv.id, ORG)) as unknown as { historyState?: string }).historyState).toBe("importing");
  });

  it("un lote vacío no escribe nada", async () => {
    const { deps } = setup();
    const r = ok(await registrarEstadosImportacion({ organizationId: ORG, channelId: CHANNEL, estados: [] }, deps));
    expect(r.resultados).toEqual([]);
  });
});
