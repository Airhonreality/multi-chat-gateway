import { describe, expect, it } from "vitest";
import { InboundEventV1 } from "../src";

/**
 * Unidad 2g (D78): el participante de un mensaje de grupo puede llevar `alternateJid`, su teléfono (@s.whatsapp.net), cuando
 * llega con @lid y el gateway conoce su mapeo. El campo es opcional; un valor que no es un JID de teléfono se rechaza.
 * Datos sintéticos.
 */

const base = {
  schemaVersion: 1,
  organizationId: "00000000-0000-4000-8000-000000000001",
  channelId: "00000000-0000-4000-8000-000000000002",
  provider: "baileys-gateway",
  providerEventId: "evt-2g",
  providerMessageId: "msg-2g",
  externalContactId: "120363000000000000@g.us",
  contactDisplayName: null,
  occurredAt: "2026-12-18T09:00:00.000Z",
  direction: "inbound",
  content: { type: "text", text: "Hola" },
};

/** Participante con @lid (sintético) y su teléfono (sintético). */
const PARTICIPANTE_LID = "200000000000002@lid";
const TELEFONO = "5215500000002@s.whatsapp.net";
const MARCA = 1_760_000_000_000;

const participante = (over: Record<string, unknown> = {}) => ({
  jid: PARTICIPANTE_LID,
  displayName: "Dani Prueba",
  displayNameRango: 1,
  displayNameMarca: MARCA,
  ...over,
});

describe("contracts: participante con teléfono alternativo (unidad 2g, D78)", () => {
  it("(b1) un participante sin alternateJid es válido y no lo gana", () => {
    const ev = InboundEventV1.parse({ ...base, participant: participante() });
    expect(ev.participant).not.toHaveProperty("alternateJid");
  });

  it("(b2) un alternateJid que es un teléfono (@s.whatsapp.net) es válido y se conserva", () => {
    const ev = InboundEventV1.parse({ ...base, participant: participante({ alternateJid: TELEFONO }) });
    expect(ev.participant).toMatchObject({ jid: PARTICIPANTE_LID, alternateJid: TELEFONO });
  });

  it("(b3) un alternateJid nulo es válido (sin teléfono conocido)", () => {
    const ev = InboundEventV1.parse({ ...base, participant: participante({ alternateJid: null }) });
    expect(ev.participant?.alternateJid).toBeNull();
  });

  it.each([
    ["un @lid", "200000000000002@lid"],
    ["un grupo", "120363000000000000@g.us"],
    ["un número sin dominio", "5215500000002"],
    ["un E.164 con signo", "+5215500000002"],
  ])("(b4) rechaza como alternateJid %s, que no es un teléfono", (_, valor) => {
    expect(() => InboundEventV1.parse({ ...base, participant: participante({ alternateJid: valor }) })).toThrow();
  });
});
