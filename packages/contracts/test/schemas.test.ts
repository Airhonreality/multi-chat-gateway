import { describe, expect, it } from "vitest";
import {
  AnalyzerOutput,
  ChannelCapabilities,
  GeneratorOutput,
  InboundEventV1,
  JudgeOutput,
  OutboundMessageV1,
  RealtimeEventV1,
} from "../src";

describe("contracts: InboundEventV1", () => {
  it("acepta un evento de texto válido", () => {
    const ev = InboundEventV1.parse({
      schemaVersion: 1,
      organizationId: "00000000-0000-4000-8000-000000000001",
      channelId: "00000000-0000-4000-8000-000000000002",
      provider: "cloud-api",
      providerEventId: "evt-1",
      providerMessageId: "msg-1",
      externalContactId: "+34600000000",
      contactDisplayName: "Cliente",
      occurredAt: new Date().toISOString(),
      direction: "inbound",
      content: { type: "text", text: "Hola" },
    });
    expect(ev.schemaVersion).toBe(1);
    expect(ev.content.type).toBe("text");
  });

  it("rechaza schemaVersion distinto de 1", () => {
    expect(() =>
      InboundEventV1.parse({ schemaVersion: 2 }),
    ).toThrow();
  });

  it("rechaza providerEventId vacío", () => {
    expect(() =>
      InboundEventV1.parse({
        schemaVersion: 1,
        organizationId: "00000000-0000-4000-8000-000000000001",
        channelId: "00000000-0000-4000-8000-000000000002",
        provider: "cloud-api",
        providerEventId: "",
        externalContactId: "+34600000000",
        occurredAt: new Date().toISOString(),
        direction: "inbound",
        content: { type: "text", text: "Hola" },
      }),
    ).toThrow();
  });
});

describe("contracts: OutboundMessageV1", () => {
  it("acepta mensaje de texto", () => {
    const msg = OutboundMessageV1.parse({
      schemaVersion: 1,
      conversationId: "00000000-0000-4000-8000-000000000001",
      clientRef: "00000000-0000-4000-8000-000000000002",
      content: { type: "text", text: "Hola mundo" },
    });
    expect(msg.clientRef).toBeDefined();
  });
});

describe("contracts: RealtimeEventV1", () => {
  it("acepta envelope válido", () => {
    const ev = RealtimeEventV1.parse({
      v: 1,
      type: "message.created",
      organizationId: "00000000-0000-4000-8000-000000000001",
      correlationId: "c-1",
      emittedAt: new Date().toISOString(),
      payload: {},
    });
    expect(ev.v).toBe(1);
  });
});

describe("contracts: ChannelCapabilities", () => {
  it("valida capacidades", () => {
    const caps = ChannelCapabilities.parse({
      maxTextLength: 4096,
      supportsTemplates: true,
      customerWindowHours: 24,
      supportsMedia: ["image", "document"],
      supportsTyping: true,
      supportsReadReceipts: true,
      deliveryGuarantee: "webhook-status",
      idempotentSend: false,
    });
    expect(caps.customerWindowHours).toBe(24);
  });
});

describe("contracts: AI schemas", () => {
  it("AnalyzerOutput", () => {
    const out = AnalyzerOutput.parse({
      intent: "quote_request",
      sentiment: "neutral",
      urgency: "normal",
      language: "es",
      entities: {
        productMentions: ["mesa"],
        quantities: [{ value: 2, unit: "pieza" }],
        dates: [],
      },
      requiresCatalog: true,
      requiresHuman: false,
      reasons: [],
    });
    expect(out.intent).toBe("quote_request");
  });

  it("GeneratorOutput", () => {
    const out = GeneratorOutput.parse({
      replyText: "Hola, la mesa cuesta 200 EUR",
      citations: [],
      actions: [],
      confidence: 0.9,
    });
    expect(out.replyText).toContain("mesa");
  });

  it("JudgeOutput", () => {
    const j = JudgeOutput.parse({
      tone: "ok",
      overpromise: false,
      mentionsUnverifiedFact: false,
      verdict: "approve",
      feedback: "",
    });
    expect(j.verdict).toBe("approve");
  });
});

describe("contracts: InboundEventV1 con nombre en vivo resuelto (unidad 2c, DP2)", () => {
  const base = {
    schemaVersion: 1,
    organizationId: "00000000-0000-4000-8000-000000000001",
    channelId: "00000000-0000-4000-8000-000000000002",
    provider: "baileys-gateway",
    providerEventId: "evt-2c",
    providerMessageId: "msg-2c",
    externalContactId: "5215512345678@s.whatsapp.net",
    contactDisplayName: "Ana agenda",
    occurredAt: "2026-12-18T09:00:00.000Z",
    direction: "inbound",
    content: { type: "text", text: "Hola" },
  };

  it("acepta y conserva el rango y la marca del nombre en vivo", () => {
    const ev = InboundEventV1.parse({ ...base, contactDisplayNameRango: 3, contactDisplayNameMarca: 1_750_000_000_000 });
    expect(ev.contactDisplayNameRango).toBe(3);
    expect(ev.contactDisplayNameMarca).toBe(1_750_000_000_000);
  });

  it("sigue aceptando un evento sin rango ni marca (los anteriores a la unidad 2c)", () => {
    const ev = InboundEventV1.parse(base);
    expect(ev.contactDisplayNameRango).toBeUndefined();
    expect(ev.contactDisplayNameMarca).toBeUndefined();
  });

  it("rechaza un rango fuera de 0 a 3 y una marca negativa", () => {
    expect(() => InboundEventV1.parse({ ...base, contactDisplayNameRango: 4 })).toThrow();
    expect(() => InboundEventV1.parse({ ...base, contactDisplayNameMarca: -1 })).toThrow();
  });
});
