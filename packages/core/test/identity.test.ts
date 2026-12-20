import { describe, expect, it } from "vitest";
import { channelIdentityId, esNombreProvisional, uuidV5 } from "../src/identity";
import { ingestInbound } from "../src";
import { CHANNEL, ORG, OTHER_ORG, inboundEvent, emptyPorts, FixedClock, SequentialIds } from "./fakes";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const DNS_NS = "6ba7b810-9dad-11d1-80b4-00c04fd430c8";

describe("uuidV5: implementación según RFC 4122", () => {
  it("reproduce el vector de referencia de la RFC (DNS, www.example.com)", () => {
    expect(uuidV5("www.example.com", DNS_NS)).toBe("2ed6657d-e927-568b-95e1-2665a8aea6a2");
  });
});

describe("esNombreProvisional: qué nombre de contacto puede sustituir un nombre real", () => {
  it("vacío, la marca '(sin nombre)', un JID en bruto y un handle '@usuario' son provisionales", () => {
    expect(esNombreProvisional("")).toBe(true);
    expect(esNombreProvisional("  ")).toBe(true);
    expect(esNombreProvisional("(sin nombre)")).toBe(true);
    expect(esNombreProvisional("280293961420929@lid")).toBe(true);
    expect(esNombreProvisional("573126314409@s.whatsapp.net")).toBe(true);
    expect(esNombreProvisional("@usuario")).toBe(true);
    expect(esNombreProvisional(" @usuario ")).toBe(true);
  });

  it("un nombre real no es provisional", () => {
    expect(esNombreProvisional("Ana Pérez")).toBe(false);
    expect(esNombreProvisional("Ana (cliente)")).toBe(false);
  });

  it("un texto con forma de teléfono o un número corto es provisional, con o sin signo, espacios o guiones", () => {
    expect(esNombreProvisional("573126314409")).toBe(true);
    expect(esNombreProvisional("+57 312 631 4409")).toBe(true);
    expect(esNombreProvisional("1234")).toBe(true);
  });
});

describe("channelIdentityId: identidad estable del contacto externo", () => {
  it("el mismo id externo y la misma organización producen siempre el mismo uuid", () => {
    const a = channelIdentityId(ORG, "+34600000000");
    expect(channelIdentityId(ORG, "+34600000000")).toBe(a);
    expect(a).toMatch(UUID_RE);
  });

  it("ids externos distintos, o la misma identidad en otra organización, producen uuid distintos", () => {
    const a = channelIdentityId(ORG, "+34600000000");
    expect(channelIdentityId(ORG, "+34600000001")).not.toBe(a);
    expect(channelIdentityId(OTHER_ORG, "+34600000000")).not.toBe(a);
  });

  it("organización e id externo no se confunden entre sí", () => {
    expect(channelIdentityId("a", "b|c")).not.toBe(channelIdentityId("a|b", "c"));
  });
});

describe("ingestInbound: el id externo se traduce al uuid estable", () => {
  it("dos eventos del mismo contacto externo llegan a la misma conversación con identityId uuid", async () => {
    const ports = emptyPorts();
    const deps = { ...ports, clock: new FixedClock(), ids: new SequentialIds() };
    const first = await ingestInbound(
      { event: inboundEvent({ providerEventId: "evt-1", providerMessageId: "m-1" }), organizationId: ORG, channelId: CHANNEL, signatureVerified: true },
      deps,
    );
    const second = await ingestInbound(
      { event: inboundEvent({ providerEventId: "evt-2", providerMessageId: "m-2" }), organizationId: ORG, channelId: CHANNEL, signatureVerified: true },
      deps,
    );
    expect(first.ok && second.ok).toBe(true);
    if (!first.ok || !second.ok) return;
    expect(second.value.conversationId).toBe(first.value.conversationId);

    const conv = await ports.conversations.findById(first.value.conversationId!, ORG);
    expect(conv!.identityId).toBe(channelIdentityId(ORG, "34600000001"));
    expect(conv!.identityId).toMatch(UUID_RE);
  });
});
