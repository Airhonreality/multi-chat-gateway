import { describe, expect, it } from "vitest";
import { AblyRealtimeAdapter, AblyRealtimeError, TOKEN_TTL_MS } from "../src/index";
import { buildCapability, MAX_CONVERSATIONS_PER_TOKEN } from "../src/channels";
import { CONV_A1, CONV_B1, FAKE_API_KEY, ORG_A, ORG_B, fakeAbly } from "./helpers";

/* (b) Token con capacidades correctas y sin acceso a otra organización. */
describe("AblyRealtimeAdapter.createTokenRequest", () => {
  it("pide solo subscribe sobre el inbox de la organización y las conversaciones indicadas", async () => {
    const client = fakeAbly();
    const issued = await new AblyRealtimeAdapter(client).createTokenRequest({ organizationId: ORG_A, conversationIds: [CONV_A1] });
    expect(client.tokenParams).toHaveLength(1);
    const capability = JSON.parse(client.tokenParams[0]!.capability) as Record<string, string[]>;
    expect(capability).toEqual({
      [`org:${ORG_A}:inbox`]: ["subscribe"],
      [`conv:${CONV_A1}`]: ["subscribe"],
    });
    expect(client.tokenParams[0]!.ttl).toBe(TOKEN_TTL_MS);
    expect(issued.channels).toEqual([`org:${ORG_A}:inbox`, `conv:${CONV_A1}`]);
  });

  it("nunca concede publish ni presence a clientes", async () => {
    const client = fakeAbly();
    await new AblyRealtimeAdapter(client).createTokenRequest({ organizationId: ORG_A, conversationIds: [CONV_A1] });
    const capability = JSON.parse(client.tokenParams[0]!.capability) as Record<string, string[]>;
    for (const ops of Object.values(capability)) {
      expect(ops).toEqual(["subscribe"]);
    }
  });

  it("sin conversaciones solo incluye el canal del inbox", async () => {
    const client = fakeAbly();
    await new AblyRealtimeAdapter(client).createTokenRequest({ organizationId: ORG_A });
    expect(JSON.parse(client.tokenParams[0]!.capability)).toEqual({ [`org:${ORG_A}:inbox`]: ["subscribe"] });
  });

  it("no incluye canales de otra organización: la capacidad solo nombra la organización pedida", async () => {
    const client = fakeAbly();
    await new AblyRealtimeAdapter(client).createTokenRequest({ organizationId: ORG_A, conversationIds: [CONV_A1] });
    const capability = client.tokenParams[0]!.capability;
    expect(capability).not.toContain(ORG_B);
    expect(capability).not.toContain(CONV_B1);
  });

  it("rechaza un organizationId que no es UUID sin pedir token", async () => {
    const client = fakeAbly();
    await expect(new AblyRealtimeAdapter(client).createTokenRequest({ organizationId: "*" })).rejects.toMatchObject({ code: "TOKEN_FAILED" });
    expect(client.tokenParams).toHaveLength(0);
  });

  it("rechaza ids de conversación con comodines o texto libre", async () => {
    const client = fakeAbly();
    const adapter = new AblyRealtimeAdapter(client);
    await expect(adapter.createTokenRequest({ organizationId: ORG_A, conversationIds: ["*"] })).rejects.toBeInstanceOf(AblyRealtimeError);
    await expect(adapter.createTokenRequest({ organizationId: ORG_A, conversationIds: ["conv:*"] })).rejects.toBeInstanceOf(AblyRealtimeError);
    expect(client.tokenParams).toHaveLength(0);
  });

  it("limita el número de conversaciones por token", () => {
    const many = Array.from({ length: MAX_CONVERSATIONS_PER_TOKEN + 1 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`);
    expect(() => buildCapability({ organizationId: ORG_A, conversationIds: many })).toThrow();
  });

  it("devuelve el TokenRequest firmado por el proveedor, sin la clave de API", async () => {
    const client = fakeAbly();
    const issued = await new AblyRealtimeAdapter(client).createTokenRequest({ organizationId: ORG_A, conversationIds: [CONV_A1] });
    expect(issued.tokenRequest).toMatchObject({ keyName: "fakeapp.fakekey", mac: "FAKE-MAC" });
    expect(JSON.stringify(issued)).not.toContain("FAKE-SECRET-VALUE");
    expect(Date.parse(issued.expiresAt)).toBeGreaterThan(Date.now());
  });

  it("un fallo del proveedor al firmar no revela la clave", async () => {
    const client = fakeAbly();
    client.failTokenWith = new Error(`invalid key ${FAKE_API_KEY}`);
    let caught: unknown;
    try {
      await new AblyRealtimeAdapter(client).createTokenRequest({ organizationId: ORG_A });
    } catch (error) {
      caught = error;
    }
    expect(caught).toMatchObject({ code: "TOKEN_FAILED" });
    expect(JSON.stringify(caught) + String(caught)).not.toContain("FAKE-SECRET-VALUE");
  });
});
