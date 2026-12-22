import { describe, expect, it } from "vitest";
import type { HistoryEventV2 } from "@agency/contracts";
import {
  channelIdentityId,
  ingestHistoryEvent,
  ingestInbound,
  marcaDeEventoGuardado,
  repararOrdenHistorial,
  type UseCaseResult,
} from "../src";
import { CHANNEL, FixedClock, ORG, SequentialIds, T0, emptyPorts, inboundEvent } from "./fakes";

/*
 * H2: el mensaje entrante en vivo guarda la hora de WhatsApp (occurredAt del evento), nunca la hora de recepción. La
 * reparación del orden rellena esa hora en los mensajes en vivo guardados sin ella, desde su evento (inbound_events).
 */

const HOUR = 3_600_000;
const WA = "34600000088@s.whatsapp.net";

function ok<T>(r: UseCaseResult<T>): T {
  if (!r.ok) throw new Error(`caso de uso falló: ${r.error.code}`);
  return r.value;
}

function historyEvent(providerMessageId: string, horasDesdeT0: number): HistoryEventV2 {
  return {
    schemaVersion: 2,
    organizationId: ORG,
    channelId: CHANNEL,
    provider: "baileys-gateway",
    providerMessageId,
    chatJid: WA,
    chatKind: "individual",
    chatDisplayName: "Chat H2",
    direction: "inbound",
    senderJid: null,
    senderDisplayName: null,
    occurredAt: new Date(T0.getTime() + horasDesdeT0 * HOUR).toISOString(),
    quotedProviderMessageId: null,
    editedAt: null,
    deletedAt: null,
    content: { type: "text", text: `historial ${providerMessageId}` },
    origin: "history",
  };
}

/** Entrante en vivo cuya hora de WhatsApp (T0 - 2 h) es anterior a la hora de recepción del reloj (T0). */
function vivo(providerEventId: string, horasDesdeT0: number) {
  return inboundEvent({
    providerEventId,
    providerMessageId: providerEventId,
    externalContactId: WA,
    contactDisplayName: "Contacto H2",
    occurredAt: new Date(T0.getTime() + horasDesdeT0 * HOUR).toISOString(),
    content: { type: "text", text: `vivo ${providerEventId}` },
  });
}

function setup() {
  const ports = emptyPorts();
  const deps = { ...ports, clock: new FixedClock(T0), ids: new SequentialIds() };
  return { ports, deps };
}

async function conversacionDe(ports: ReturnType<typeof setup>["ports"]) {
  return (await ports.conversations.findByChannelIdentity(CHANNEL, channelIdentityId(ORG, WA)))!;
}

describe("H2: la ingesta en vivo guarda la hora de WhatsApp", () => {
  it("un entrante de texto guarda occurredAt igual a la marca del evento, no la hora de recepción", async () => {
    const { ports, deps } = setup();
    ok(await ingestInbound(
      { event: vivo("wa-1", -2), organizationId: ORG, channelId: CHANNEL, signatureVerified: true },
      deps,
    ));
    const conv = await conversacionDe(ports);
    const [mensaje] = await ports.messages.findByConversation(conv.id, ORG);
    expect(mensaje!.occurredAt).toEqual(new Date(T0.getTime() - 2 * HOUR));
    expect(mensaje!.createdAt).toEqual(T0);
    // La hora del último mensaje es la de WhatsApp, no la de recepción.
    expect((await ports.conversations.findById(conv.id, ORG))!.lastMessageAt).toEqual(new Date(T0.getTime() - 2 * HOUR));
  });
});

describe("H2: la reparación rellena la hora de WhatsApp de los mensajes en vivo sin ella", () => {
  /**
   * Chat con un entrante en vivo cuya hora de WhatsApp (T0 - 2 h) es anterior a un mensaje de historial (T0 - 1 h), y con
   * `occurredAt` borrado para simular el estado heredado (29 mensajes en la base real).
   */
  async function prepararHeredado() {
    const { ports, deps } = setup();
    ok(await ingestHistoryEvent({ event: historyEvent("h-1", -1), organizationId: ORG, channelId: CHANNEL, signatureVerified: true }, deps));
    ok(await ingestInbound({ event: vivo("wa-legado", -2), organizationId: ORG, channelId: CHANNEL, signatureVerified: true }, deps));
    const conv = await conversacionDe(ports);
    const vivoGuardado = (await ports.messages.findByConversation(conv.id, ORG)).find((m) => m.providerMessageId === "wa-legado")!;
    ports.messages.items.set(vivoGuardado.id, { ...vivoGuardado, occurredAt: null });
    ports.conversations.items.set(conv.id, { ...(await ports.conversations.findById(conv.id, ORG))!, lastMessageAt: T0 });
    return { ports, convId: conv.id, vivoId: vivoGuardado.id };
  }

  it("dry-run cuenta el relleno sin escribir", async () => {
    const { ports, convId, vivoId } = await prepararHeredado();
    const simulada = ok(await repararOrdenHistorial({ organizationId: ORG, dryRun: true }, ports));
    expect(simulada.occurredAtRellenados).toBe(1);
    expect(simulada.dryRun).toBe(true);
    expect(ports.messages.items.get(vivoId)!.occurredAt).toBeNull();
    expect((await ports.conversations.findById(convId, ORG))!.lastMessageAt).toEqual(T0);
  });

  it("la pasada real fija la hora de WhatsApp, reordena y corrige la hora del último mensaje; la segunda no cambia nada", async () => {
    const { ports, convId, vivoId } = await prepararHeredado();
    const real = ok(await repararOrdenHistorial({ organizationId: ORG, dryRun: false }, ports));
    expect(real).toMatchObject({ occurredAtRellenados: 1, chatsCorregidos: 1, fallidos: 0 });

    expect(ports.messages.items.get(vivoId)!.occurredAt).toEqual(new Date(T0.getTime() - 2 * HOUR));
    const mensajes = await ports.messages.findByConversation(convId, ORG);
    // El vivo (T0 - 2 h) va antes que el de historial (T0 - 1 h), aunque lo recibieran después.
    expect(mensajes.map((m) => m.providerMessageId)).toEqual(["wa-legado", "h-1"]);
    expect(mensajes.map((m) => m.seq)).toEqual([1, 2]);
    // La hora del último mensaje es la del de historial (T0 - 1 h), no la de recepción del vivo (T0).
    expect((await ports.conversations.findById(convId, ORG))!.lastMessageAt).toEqual(new Date(T0.getTime() - HOUR));

    const segunda = ok(await repararOrdenHistorial({ organizationId: ORG, dryRun: false }, ports));
    expect(segunda).toMatchObject({ occurredAtRellenados: 0, chatsCorregidos: 0, mensajesRenumerados: 0, lastMessageAtCorregidos: 0 });
  });

  it("un mensaje en vivo sin evento guardado no recibe hora: la reparación no la inventa", async () => {
    const { ports, deps } = setup();
    ok(await ingestInbound({ event: vivo("wa-sin-evento", -2), organizationId: ORG, channelId: CHANNEL, signatureVerified: true }, deps));
    const conv = await conversacionDe(ports);
    const mensaje = (await ports.messages.findByConversation(conv.id, ORG))[0]!;
    ports.messages.items.set(mensaje.id, { ...mensaje, occurredAt: null, clientRef: "evento-que-no-existe" });

    const real = ok(await repararOrdenHistorial({ organizationId: ORG, dryRun: false }, ports));
    expect(real.occurredAtRellenados).toBe(0);
    expect(ports.messages.items.get(mensaje.id)!.occurredAt).toBeNull();
  });

  it("un mensaje de historial no se toca aunque su occurredAt sea nulo (su hora viene de su propio evento)", async () => {
    const { ports, deps } = setup();
    ok(await ingestHistoryEvent({ event: historyEvent("h-2", -3), organizationId: ORG, channelId: CHANNEL, signatureVerified: true }, deps));
    const conv = await conversacionDe(ports);
    const mensaje = (await ports.messages.findByConversation(conv.id, ORG))[0]!;
    // Un mensaje de historial guardado con occurredAt nulo (estado heredado) no se rellena desde inbound_events.
    ports.messages.items.set(mensaje.id, { ...mensaje, occurredAt: null });
    const real = ok(await repararOrdenHistorial({ organizationId: ORG, dryRun: false }, ports));
    expect(real.occurredAtRellenados).toBe(0);
    expect(ports.messages.items.get(mensaje.id)!.occurredAt).toBeNull();
  });
});

describe("H2: marcaDeEventoGuardado solo acepta una hora de WhatsApp válida", () => {
  it("devuelve la fecha del occurredAt ISO del payload", () => {
    expect(marcaDeEventoGuardado({ occurredAt: "2026-12-22T11:56:47.000Z" })).toEqual(new Date("2026-12-22T11:56:47.000Z"));
  });

  it("null sin payload, sin occurredAt, con texto que no es fecha o fuera del rango de marcas (1970)", () => {
    expect(marcaDeEventoGuardado(null)).toBeNull();
    expect(marcaDeEventoGuardado({})).toBeNull();
    expect(marcaDeEventoGuardado({ occurredAt: 12345 })).toBeNull();
    expect(marcaDeEventoGuardado({ occurredAt: "no es una fecha" })).toBeNull();
    expect(marcaDeEventoGuardado({ occurredAt: "1970-01-01T00:00:00.000Z" })).toBeNull();
  });
});
