import { describe, expect, it } from "vitest";
import type { OutboundMessageV1 } from "@agency/contracts";
import { CloudApiChannel } from "../src/channel";
import { CONVERSATION_ID, FakeCall, fakeFetch, makeConfig, throwingFetch } from "./helpers";

const ctx = { organizationId: "00000000-0000-4000-8000-0000000000a1", conversationId: CONVERSATION_ID, actor: "human" as const };

function textMsg(text = "Hola, le confirmamos su cotización."): OutboundMessageV1 {
  return {
    schemaVersion: 1,
    conversationId: CONVERSATION_ID,
    clientRef: "00000000-0000-4000-8000-0000000000e1",
    content: { type: "text", text },
  };
}

function templateMsg(params?: string[]): OutboundMessageV1 {
  return {
    schemaVersion: 1,
    conversationId: CONVERSATION_ID,
    clientRef: "00000000-0000-4000-8000-0000000000e2",
    content: { type: "template", name: "recordatorio_visita", language: "es", ...(params ? { params } : {}) },
  };
}

const TEMPLATES = { recordatorio_visita: { language: "es", bodyParams: 2 } };

describe("envío de texto", () => {
  it("POST a /{version}/{phone_number_id}/messages con el payload de texto y el token", async () => {
    const calls: FakeCall[] = [];
    const channel = new CloudApiChannel(makeConfig({ fetch: fakeFetch(200, { messages: [{ id: "wamid.FICTICIO_ENVIO_0002" }] }, calls) }));
    const res = await channel.send(textMsg(), ctx);
    expect(res).toEqual({ ok: true, value: { providerMessageId: "wamid.FICTICIO_ENVIO_0002" } });
    expect(calls).toHaveLength(1);
    const call = calls[0]!;
    expect(call.method).toBe("POST");
    expect(call.url).toBe("https://graph.invalid/vTEST/100000000000001/messages");
    expect(call.headers.authorization).toBe("Bearer TOKEN-FALSO-SOLO-PRUEBAS");
    expect(call.body).toEqual({
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: "5550000001",
      type: "text",
      text: { preview_url: false, body: "Hola, le confirmamos su cotización." },
    });
  });

  it("el token no aparece en el cuerpo enviado", async () => {
    const calls: FakeCall[] = [];
    const channel = new CloudApiChannel(makeConfig({ fetch: fakeFetch(200, { messages: [{ id: "wamid.F" }] }, calls) }));
    await channel.send(textMsg(), ctx);
    expect(JSON.stringify(calls[0]!.body)).not.toContain("TOKEN-FALSO");
  });

  it("éxito sin id de mensaje devuelve providerMessageId null", async () => {
    const channel = new CloudApiChannel(makeConfig({ fetch: fakeFetch(200, { messages: [] }) }));
    expect(await channel.send(textMsg(), ctx)).toEqual({ ok: true, value: { providerMessageId: null } });
  });

  it("ventana de 24 h cerrada: WINDOW_CLOSED sin llamar a la red", async () => {
    const calls: FakeCall[] = [];
    const channel = new CloudApiChannel(
      makeConfig({ fetch: fakeFetch(200, {}, calls), lastInboundAt: new Date("2026-11-03T11:59:00.000Z") }),
    );
    const res = await channel.send(textMsg(), ctx);
    expect(res).toMatchObject({ ok: false, error: { code: "WINDOW_CLOSED", retryable: false } });
    expect(calls).toHaveLength(0);
  });

  it("sin ningún inbound registrado la ventana está cerrada", async () => {
    const channel = new CloudApiChannel(makeConfig({ lastInboundAt: null }));
    expect(await channel.send(textMsg(), ctx)).toMatchObject({ ok: false, error: { code: "WINDOW_CLOSED" } });
  });

  it("windowPolicy allow deja pasar el texto y deja la decisión a Meta", async () => {
    const channel = new CloudApiChannel(makeConfig({ lastInboundAt: null }));
    const msg = { ...textMsg(), windowPolicy: "allow" as const };
    expect(await channel.send(msg, ctx)).toMatchObject({ ok: true });
  });

  it("destinatario no resuelto: INVALID_NUMBER sin red", async () => {
    const calls: FakeCall[] = [];
    const cfg = makeConfig({ fetch: fakeFetch(200, {}, calls) });
    cfg.resolveRecipient = async () => null;
    expect(await new CloudApiChannel(cfg).send(textMsg(), ctx)).toMatchObject({ ok: false, error: { code: "INVALID_NUMBER", retryable: false } });
    expect(calls).toHaveLength(0);
  });

  it("fallo al resolver el destinatario es transitorio", async () => {
    const cfg = makeConfig();
    cfg.resolveRecipient = async () => {
      throw new Error("base no disponible");
    };
    expect(await new CloudApiChannel(cfg).send(textMsg(), ctx)).toMatchObject({ ok: false, error: { code: "TRANSIENT", retryable: true } });
  });
});

describe("clasificación de errores de Graph API", () => {
  const cases: Array<[string, number, unknown, { code: string; retryable: boolean }]> = [
    ["429 es transitorio por límite de envíos", 429, {}, { code: "RATE_LIMITED", retryable: true }],
    ["500 es transitorio", 500, {}, { code: "TRANSIENT", retryable: true }],
    ["503 es transitorio", 503, {}, { code: "TRANSIENT", retryable: true }],
    ["401 es de credenciales", 401, {}, { code: "UNAUTHORIZED", retryable: false }],
    ["403 es de credenciales", 403, {}, { code: "UNAUTHORIZED", retryable: false }],
    ["400 con código 190 es de credenciales", 400, { error: { code: 190, message: "token caducado" } }, { code: "UNAUTHORIZED", retryable: false }],
    ["400 con código 131047 es ventana cerrada", 400, { error: { code: 131047, message: "re-engagement" } }, { code: "WINDOW_CLOSED", retryable: false }],
    ["400 con código 131030 es destinatario inválido", 400, { error: { code: 131030, message: "no permitido" } }, { code: "INVALID_NUMBER", retryable: false }],
    ["400 con código 130429 es límite de tasa", 400, { error: { code: 130429, message: "throughput" } }, { code: "RATE_LIMITED", retryable: true }],
    ["400 de validación genérico es permanente", 400, { error: { code: 100, message: "parámetro inválido" } }, { code: "PERMANENT", retryable: false }],
    ["400 con cuerpo no JSON es permanente", 400, "<html>", { code: "PERMANENT", retryable: false }],
    ["404 es permanente", 404, { error: { code: 33, message: "no existe" } }, { code: "PERMANENT", retryable: false }],
  ];

  for (const [name, status, body, expected] of cases) {
    it(name, async () => {
      const channel = new CloudApiChannel(makeConfig({ fetch: fakeFetch(status, body) }));
      const res = await channel.send(textMsg(), ctx);
      expect(res).toMatchObject({ ok: false, error: expected });
    });
  }

  it("fallo de red sin respuesta es transitorio", async () => {
    const channel = new CloudApiChannel(makeConfig({ fetch: throwingFetch() }));
    expect(await channel.send(textMsg(), ctx)).toMatchObject({ ok: false, error: { code: "TRANSIENT", retryable: true } });
  });

  it("éxito HTTP con cuerpo no interpretable es UNKNOWN, no reintentable (podría haberse enviado)", async () => {
    const channel = new CloudApiChannel(makeConfig({ fetch: fakeFetch(200, "no-json") }));
    expect(await channel.send(textMsg(), ctx)).toMatchObject({ ok: false, error: { code: "UNKNOWN", retryable: false } });
  });

  it("el mensaje de error del proveedor no incluye el token", async () => {
    const channel = new CloudApiChannel(makeConfig({ fetch: fakeFetch(401, { error: { message: "Invalid OAuth access token" } }) }));
    const res = await channel.send(textMsg(), ctx);
    expect(JSON.stringify(res)).not.toContain("TOKEN-FALSO");
  });

  it("token no disponible es transitorio y no llama a la red", async () => {
    const calls: FakeCall[] = [];
    const cfg = makeConfig({ fetch: fakeFetch(200, {}, calls) });
    cfg.getAccessToken = async () => {
      throw new Error("secretos no disponibles");
    };
    expect(await new CloudApiChannel(cfg).send(textMsg(), ctx)).toMatchObject({ ok: false, error: { code: "TRANSIENT" } });
    expect(calls).toHaveLength(0);
  });
});

describe("plantillas", () => {
  it("envía una plantilla registrada con sus parámetros de cuerpo", async () => {
    const calls: FakeCall[] = [];
    const channel = new CloudApiChannel(
      makeConfig({ fetch: fakeFetch(200, { messages: [{ id: "wamid.FICTICIO_TPL_0001" }] }, calls), templates: TEMPLATES, lastInboundAt: null }),
    );
    const res = await channel.send(templateMsg(["Cliente Ficticio", "jueves 10:00"]), ctx);
    expect(res).toEqual({ ok: true, value: { providerMessageId: "wamid.FICTICIO_TPL_0001" } });
    expect(calls[0]!.body).toEqual({
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: "5550000001",
      type: "template",
      template: {
        name: "recordatorio_visita",
        language: { code: "es" },
        components: [
          {
            type: "body",
            parameters: [
              { type: "text", text: "Cliente Ficticio" },
              { type: "text", text: "jueves 10:00" },
            ],
          },
        ],
      },
    });
  });

  it("una plantilla puede enviarse aunque la ventana esté cerrada", async () => {
    const channel = new CloudApiChannel(makeConfig({ templates: TEMPLATES, lastInboundAt: null }));
    expect(await channel.send(templateMsg(["a", "b"]), ctx)).toMatchObject({ ok: true });
  });

  it("plantilla no registrada: PERMANENT sin red", async () => {
    const calls: FakeCall[] = [];
    const channel = new CloudApiChannel(makeConfig({ fetch: fakeFetch(200, {}, calls), templates: TEMPLATES }));
    const msg = { ...templateMsg(["a", "b"]), content: { type: "template" as const, name: "no_existe", language: "es" } };
    expect(await channel.send(msg, ctx)).toMatchObject({ ok: false, error: { code: "PERMANENT", retryable: false } });
    expect(calls).toHaveLength(0);
  });

  it("número de parámetros distinto del exigido: PERMANENT sin red", async () => {
    const calls: FakeCall[] = [];
    const channel = new CloudApiChannel(makeConfig({ fetch: fakeFetch(200, {}, calls), templates: TEMPLATES }));
    expect(await channel.send(templateMsg(["solo uno"]), ctx)).toMatchObject({ ok: false, error: { code: "PERMANENT" } });
    expect(calls).toHaveLength(0);
  });

  it("idioma distinto del registrado: PERMANENT sin red", async () => {
    const calls: FakeCall[] = [];
    const channel = new CloudApiChannel(makeConfig({ fetch: fakeFetch(200, {}, calls), templates: TEMPLATES }));
    const msg = { ...templateMsg(["a", "b"]), content: { type: "template" as const, name: "recordatorio_visita", language: "en", params: ["a", "b"] } };
    expect(await channel.send(msg, ctx)).toMatchObject({ ok: false, error: { code: "PERMANENT" } });
    expect(calls).toHaveLength(0);
  });
});

describe("tipos de contenido no soportados en esta etapa", () => {
  it("medios e interactivos salientes: PERMANENT sin red y capacidades coherentes", async () => {
    const calls: FakeCall[] = [];
    const channel = new CloudApiChannel(makeConfig({ fetch: fakeFetch(200, {}, calls) }));
    const media: OutboundMessageV1 = {
      ...textMsg(),
      content: { type: "media", kind: "image", mediaRef: {}, caption: null },
    };
    expect(await channel.send(media, ctx)).toMatchObject({ ok: false, error: { code: "PERMANENT" } });
    expect(calls).toHaveLength(0);
    expect(channel.capabilities.supportsMedia).toEqual([]);
    expect(channel.capabilities.idempotentSend).toBe(false);
    expect(channel.capabilities.deliveryGuarantee).toBe("webhook-status");
    expect(channel.capabilities.customerWindowHours).toBe(24);
  });
});
