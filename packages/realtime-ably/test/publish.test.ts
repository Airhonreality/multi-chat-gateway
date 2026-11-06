import { describe, expect, it } from "vitest";
import { AblyRealtimeAdapter, ABLY_MAX_MESSAGE_BYTES, AblyRealtimeError } from "../src/index";
import { CONV_A1, ORG_A, ORG_B, event, fakeAbly, FAKE_API_KEY } from "./helpers";

/* (a) Publicación en org:{id}:inbox y conv:{id} con el formato RealtimeEventV1. */
describe("AblyRealtimeAdapter.publish", () => {
  it("publica un evento de conversación en conv:{id} con el type como nombre", async () => {
    const client = fakeAbly();
    const adapter = new AblyRealtimeAdapter(client);
    const e = event();
    await adapter.publish(`conv:${CONV_A1}`, e);
    expect(client.publishes).toHaveLength(1);
    expect(client.publishes[0]).toEqual({ channel: `conv:${CONV_A1}`, name: "message.created", data: e });
  });

  it("publica conversation.updated en org:{id}:inbox", async () => {
    const client = fakeAbly();
    const adapter = new AblyRealtimeAdapter(client);
    const e = event({ type: "conversation.updated", seq: undefined });
    await adapter.publish(`org:${ORG_A}:inbox`, e);
    expect(client.publishes[0]).toMatchObject({ channel: `org:${ORG_A}:inbox`, name: "conversation.updated" });
    expect(client.publishes[0]!.data).toEqual(e);
  });

  it("el dato publicado conserva el envelope v1 completo (validado con el esquema)", async () => {
    const client = fakeAbly();
    await new AblyRealtimeAdapter(client).publish(`conv:${CONV_A1}`, event());
    const data = client.publishes[0]!.data as Record<string, unknown>;
    expect(Object.keys(data).sort()).toEqual(["conversationId", "correlationId", "emittedAt", "organizationId", "payload", "seq", "type", "v"]);
    expect(data.v).toBe(1);
  });

  it("rechaza un evento que no cumple RealtimeEventV1 sin publicar", async () => {
    const client = fakeAbly();
    const bad = { ...event(), v: 2 } as unknown as ReturnType<typeof event>;
    await expect(new AblyRealtimeAdapter(client).publish(`conv:${CONV_A1}`, bad)).rejects.toMatchObject({ code: "INVALID_EVENT" });
    expect(client.publishes).toHaveLength(0);
  });

  it("no publica en el inbox de otra organización", async () => {
    const client = fakeAbly();
    await expect(new AblyRealtimeAdapter(client).publish(`org:${ORG_B}:inbox`, event({ type: "conversation.updated" }))).rejects.toMatchObject({
      code: "CHANNEL_NOT_ALLOWED",
    });
    expect(client.publishes).toHaveLength(0);
  });

  it("no publica un evento en una conversación distinta de la del canal", async () => {
    const client = fakeAbly();
    const other = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    await expect(new AblyRealtimeAdapter(client).publish(`conv:${other}`, event())).rejects.toMatchObject({ code: "CHANNEL_NOT_ALLOWED" });
    expect(client.publishes).toHaveLength(0);
  });

  it("rechaza eventos mayores que el límite de Ably", async () => {
    const client = fakeAbly();
    const big = event({ payload: { texto: "x".repeat(ABLY_MAX_MESSAGE_BYTES) } });
    await expect(new AblyRealtimeAdapter(client).publish(`conv:${CONV_A1}`, big)).rejects.toMatchObject({ code: "PAYLOAD_TOO_LARGE" });
    expect(client.publishes).toHaveLength(0);
  });

  it("un fallo del proveedor se envuelve sin reenviar su mensaje ni la clave", async () => {
    const client = fakeAbly();
    client.failPublishWith = new Error(`401 Unauthorized, key=${FAKE_API_KEY}`);
    const adapter = new AblyRealtimeAdapter(client);
    let caught: unknown;
    try {
      await adapter.publish(`conv:${CONV_A1}`, event());
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(AblyRealtimeError);
    expect((caught as AblyRealtimeError).code).toBe("PUBLISH_FAILED");
    expect(String(caught)).not.toContain("FAKE-SECRET-VALUE");
    expect(JSON.stringify(caught)).not.toContain("FAKE-SECRET-VALUE");
  });
});
