import { describe, expect, it } from "vitest";
import type { HistoryEventV2 } from "@agency/contracts";
import {
  channelIdentityId,
  ingestHistoryEvent,
  planificarOrdenChat,
  repararOrdenHistorial,
  ultimoInstanteContable,
  type UseCaseResult,
} from "../src";
import { CHANNEL, FixedClock, ORG, SequentialIds, T0, emptyPorts } from "./fakes";

/*
 * H1: un aviso de sistema (content.type "system") no crea la conversación de un chat, no cuenta como última actividad y
 * no mueve la bandeja. Sigue en la línea de tiempo de un chat que ya existe.
 */

const HOUR = 3_600_000;
const JID = "34600000099@s.whatsapp.net";

function ok<T>(r: UseCaseResult<T>): T {
  if (!r.ok) throw new Error(`caso de uso falló: ${r.error.code}`);
  return r.value;
}

function evento(providerMessageId: string, horasDesdeT0: number, content: HistoryEventV2["content"], chatJid = JID): HistoryEventV2 {
  return {
    schemaVersion: 2,
    organizationId: ORG,
    channelId: CHANNEL,
    provider: "baileys-gateway",
    providerMessageId,
    chatJid,
    chatKind: "individual",
    chatDisplayName: "Chat de avisos",
    direction: "inbound",
    senderJid: null,
    senderDisplayName: null,
    occurredAt: new Date(T0.getTime() + horasDesdeT0 * HOUR).toISOString(),
    quotedProviderMessageId: null,
    editedAt: null,
    deletedAt: null,
    content,
    origin: "history",
  };
}

const texto = (t: string): HistoryEventV2["content"] => ({ type: "text", text: t });
const aviso = (t: string): HistoryEventV2["content"] => ({ type: "system", text: `Aviso de sistema (${t})` });

function setup() {
  const ports = emptyPorts();
  const deps = { ...ports, clock: new FixedClock(T0), ids: new SequentialIds() };
  const ingerir = async (event: HistoryEventV2) =>
    ingestHistoryEvent({ event, organizationId: ORG, channelId: CHANNEL, signatureVerified: true }, deps);
  return { ports, deps, ingerir };
}

describe("H1: un lote de solo avisos no crea conversación", () => {
  it("un aviso de un chat sin conversación se acepta sin crear nada: ni conversación, ni contacto, ni mensaje", async () => {
    const { ports, ingerir } = setup();
    const r = ok(await ingerir(evento("av-1", -2, aviso("change_username"))));
    expect(r).toMatchObject({ isDuplicate: false, skipped: "aviso_sin_conversacion", conversationId: null, messageId: null });
    expect(ports.conversations.items.size).toBe(0);
    expect(ports.messages.items.size).toBe(0);
    expect(ports.contacts.items.size).toBe(0);
  });

  it("un lote de solo avisos del mismo chat no deja ninguna conversación", async () => {
    const { ports, ingerir } = setup();
    for (const [i, t] of ["change_username", "e2e_encrypted_now", "disappearing_mode"].entries()) {
      ok(await ingerir(evento(`av-lote-${i}`, -3 + i, aviso(t))));
    }
    expect(ports.conversations.items.size).toBe(0);
    expect(ports.messages.items.size).toBe(0);
  });

  it("un mensaje real del chat sí crea la conversación", async () => {
    const { ports, ingerir } = setup();
    ok(await ingerir(evento("av-previo", -3, aviso("change_username"))));
    ok(await ingerir(evento("txt-1", -2, texto("hola"))));
    const conv = await ports.conversations.findByChannelIdentity(CHANNEL, channelIdentityId(ORG, JID));
    expect(conv).not.toBeNull();
    expect((await ports.messages.findByConversation(conv!.id, ORG)).map((m) => m.providerMessageId)).toEqual(["txt-1"]);
  });
});

describe("H1: un aviso en un chat existente va a la línea de tiempo pero no a la última actividad", () => {
  it("guarda el aviso en el chat, no cambia la hora del último mensaje y no cuenta como último mensaje", async () => {
    const { ports, ingerir } = setup();
    ok(await ingerir(evento("txt-1", -5, texto("primero"))));
    const conv = (await ports.conversations.findByChannelIdentity(CHANNEL, channelIdentityId(ORG, JID)))!;
    const horaAntes = (await ports.conversations.findById(conv.id, ORG))!.lastMessageAt;

    // Un aviso posterior en el tiempo: no debe convertirse en la hora del último mensaje.
    const r = ok(await ingerir(evento("av-posterior", -1, aviso("e2e_encrypted_now"))));
    expect(r).toMatchObject({ isDuplicate: false, conversationId: conv.id });
    expect("skipped" in r).toBe(false);
    const mensajes = await ports.messages.findByConversation(conv.id, ORG);
    expect(mensajes.map((m) => m.contentType)).toEqual(["text", "system"]);
    expect((await ports.conversations.findById(conv.id, ORG))!.lastMessageAt).toEqual(horaAntes);
  });

  it("la regla pura de la hora del último mensaje ignora los avisos", () => {
    const base = { status: "received", origin: "history" as const, providerMessageId: null, createdAt: T0 };
    const texto = { ...base, id: "t", occurredAt: new Date(T0.getTime() - 5 * HOUR), contentType: "text" };
    const aviso = { ...base, id: "a", occurredAt: new Date(T0.getTime() - 1 * HOUR), contentType: "system" };
    expect(ultimoInstanteContable([texto, aviso])).toEqual(new Date(T0.getTime() - 5 * HOUR));
    expect(ultimoInstanteContable([aviso])).toBeNull();
  });

  it("la planificación de la reparación pone la hora del último mensaje sin avisos", () => {
    const base = { status: "received", origin: "history" as const, providerMessageId: null, createdAt: T0, seq: 0 };
    const mensajes = [
      { ...base, id: "t", seq: 1, occurredAt: new Date(T0.getTime() - 5 * HOUR), contentType: "text" },
      { ...base, id: "a", seq: 2, occurredAt: new Date(T0.getTime() - 1 * HOUR), contentType: "system" },
    ];
    const plan = planificarOrdenChat(mensajes, { lastSeq: 2, lastMessageAt: new Date(T0.getTime() - 1 * HOUR) });
    expect(plan.lastMessageAtEsperada).toEqual(new Date(T0.getTime() - 5 * HOUR));
    expect(plan.lastMessageAtCambia).toBe(true);
  });

  it("la etapa de reparación corrige una última hora heredada que contaba un aviso, y no borra la conversación", async () => {
    const { ports, ingerir, deps } = setup();
    ok(await ingerir(evento("txt-1", -5, texto("primero"))));
    ok(await ingerir(evento("av-1", -1, aviso("e2e_encrypted"))));
    const conv = (await ports.conversations.findByChannelIdentity(CHANNEL, channelIdentityId(ORG, JID)))!;
    // Estado heredado: la hora del último mensaje cuenta el aviso.
    ports.conversations.items.set(conv.id, { ...conv, lastMessageAt: new Date(T0.getTime() - 1 * HOUR) });

    const real = ok(await repararOrdenHistorial({ organizationId: ORG, dryRun: false }, { ...deps }));
    expect(real.lastMessageAtCorregidos).toBe(1);
    expect((await ports.conversations.findById(conv.id, ORG))!.lastMessageAt).toEqual(new Date(T0.getTime() - 5 * HOUR));
    expect(await ports.messages.findByConversation(conv.id, ORG)).toHaveLength(2);
  });
});
