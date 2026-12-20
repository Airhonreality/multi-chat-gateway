import { describe, expect, it } from "vitest";
import { InboundEventV1 } from "../src";

/**
 * Unidad 2f (D75): un mensaje de grupo en vivo lleva el participante que lo escribe (su JID, y el nombre que el gateway
 * resuelve para él con su rango y su marca). El campo es opcional: un evento sin participante sigue siendo válido.
 */

const base = {
  schemaVersion: 1,
  organizationId: "00000000-0000-4000-8000-000000000001",
  channelId: "00000000-0000-4000-8000-000000000002",
  provider: "baileys-gateway",
  providerEventId: "evt-2f",
  providerMessageId: "msg-2f",
  externalContactId: "120363000000000000@g.us",
  contactDisplayName: null,
  occurredAt: "2026-12-18T09:00:00.000Z",
  direction: "inbound",
  content: { type: "text", text: "Hola" },
};

/** Participante sintético de un grupo (nunca un número real). */
const PARTICIPANTE = "5215500000002@s.whatsapp.net";
const MARCA = 1_760_000_000_000;

describe("contracts: InboundEventV1 con participante de grupo (unidad 2f, D75)", () => {
  it("acepta un evento sin participante (un chat individual o un grupo sin participante)", () => {
    const ev = InboundEventV1.parse(base);
    expect(ev).not.toHaveProperty("participant");
  });

  it("acepta y conserva el participante con su nombre, su rango y su marca", () => {
    const ev = InboundEventV1.parse({
      ...base,
      participant: { jid: PARTICIPANTE, displayName: "Carla Prueba", displayNameRango: 1, displayNameMarca: MARCA },
    });
    expect(ev.participant).toEqual({ jid: PARTICIPANTE, displayName: "Carla Prueba", displayNameRango: 1, displayNameMarca: MARCA });
  });

  it("acepta un participante sin nombre real (displayName null, sin rango ni marca)", () => {
    const ev = InboundEventV1.parse({ ...base, participant: { jid: PARTICIPANTE, displayName: null } });
    expect(ev.participant).toEqual({ jid: PARTICIPANTE, displayName: null });
  });

  it("rechaza un participante sin jid", () => {
    expect(() =>
      InboundEventV1.parse({ ...base, participant: { displayName: "Carla Prueba", displayNameRango: 1, displayNameMarca: MARCA } }),
    ).toThrow();
  });

  it("rechaza un participante con una marca no numérica", () => {
    expect(() =>
      InboundEventV1.parse({
        ...base,
        participant: { jid: PARTICIPANTE, displayName: "Carla Prueba", displayNameRango: 1, displayNameMarca: "ayer" },
      }),
    ).toThrow();
  });

  it("rechaza un rango de participante fuera de 0 a 3", () => {
    expect(() =>
      InboundEventV1.parse({
        ...base,
        participant: { jid: PARTICIPANTE, displayName: "Carla Prueba", displayNameRango: 4, displayNameMarca: MARCA },
      }),
    ).toThrow();
  });
});
