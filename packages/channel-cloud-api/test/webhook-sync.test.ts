import { describe, expect, it } from "vitest";
import { handleWebhookPost, handleWebhookVerification } from "../src/webhook";
import { makeConfig, MemorySink, signed, TEST_SECRETS, loadFixture } from "./helpers";
import type { WebhookSink } from "../src/types";

const cfg = makeConfig();

/** Cuerpo con dos mensajes de texto, para simular caídas a mitad de lote. */
function twoMessagesBody(): string {
  return JSON.stringify({
    object: "whatsapp_business_account",
    entry: [
      {
        id: "100000000000000",
        changes: [
          {
            field: "messages",
            value: {
              metadata: { phone_number_id: "100000000000001" },
              contacts: [{ wa_id: "5550000001", profile: { name: "Cliente Ficticio" } }],
              messages: [
                { from: "5550000001", id: "wamid.FICTICIO_LOTE_0001", timestamp: "1767225600", type: "text", text: { body: "uno" } },
                { from: "5550000001", id: "wamid.FICTICIO_LOTE_0002", timestamp: "1767225601", type: "text", text: { body: "dos" } },
              ],
            },
          },
        ],
      },
    ],
  });
}

describe("sincronía: persistencia antes de confirmar", () => {
  it("si la base no responde, el webhook devuelve 503 y no confirma el mensaje", async () => {
    const body = await loadFixture("webhook-text");
    const sink = new MemorySink();
    sink.down = true;
    const res = await handleWebhookPost({ headers: signed(body), rawBody: body }, cfg, TEST_SECRETS, sink);
    expect(res.status).toBe(503);
    expect(res.reason).toBe("PERSISTENCE_UNAVAILABLE");
    expect(sink.events.size).toBe(0);
  });

  it("un puerto que lanza en el reenvío de estados también produce 503", async () => {
    const body = await loadFixture("webhook-status-delivered");
    const sink = new MemorySink();
    sink.down = true;
    const res = await handleWebhookPost({ headers: signed(body), rawBody: body }, cfg, TEST_SECRETS, sink);
    expect(res.status).toBe(503);
  });

  it("un sink que lanza sin el tipo de error de la base también es 503 y el detalle no sale en la respuesta", async () => {
    const body = await loadFixture("webhook-text");
    const throwingSink: WebhookSink = {
      saveInbound: async () => {
        throw new Error("conexión rechazada: postgres://usuario:clave@host");
      },
      applyStatus: async () => {},
    };
    const res = await handleWebhookPost({ headers: signed(body), rawBody: body }, cfg, TEST_SECRETS, throwingSink);
    expect(res.status).toBe(503);
    expect(JSON.stringify(res)).not.toContain("postgres://");
  });

  it("tras recuperarse la base, el reintento de Meta confirma y persiste exactamente una vez", async () => {
    const body = await loadFixture("webhook-text");
    const sink = new MemorySink();
    sink.down = true;
    expect((await handleWebhookPost({ headers: signed(body), rawBody: body }, cfg, TEST_SECRETS, sink)).status).toBe(503);
    sink.down = false;
    const retry = await handleWebhookPost({ headers: signed(body), rawBody: body }, cfg, TEST_SECRETS, sink);
    expect(retry.status).toBe(200);
    expect(sink.events.size).toBe(1);
  });
});

describe("sincronía: reenvíos sin duplicados", () => {
  it("el mismo webhook dos veces produce un único evento persistido", async () => {
    const body = await loadFixture("webhook-text");
    const sink = new MemorySink();
    const first = await handleWebhookPost({ headers: signed(body), rawBody: body }, cfg, TEST_SECRETS, sink);
    const second = await handleWebhookPost({ headers: signed(body), rawBody: body }, cfg, TEST_SECRETS, sink);
    expect(first).toMatchObject({ status: 200, duplicates: 0 });
    expect(second).toMatchObject({ status: 200, duplicates: 1 });
    expect(sink.events.size).toBe(1);
  });

  it("caída a mitad de lote: el reintento completo no duplica lo ya guardado", async () => {
    const body = twoMessagesBody();
    const sink = new MemorySink();
    sink.failAfter = 1;
    const failed = await handleWebhookPost({ headers: signed(body), rawBody: body }, cfg, TEST_SECRETS, sink);
    expect(failed.status).toBe(503);
    expect(sink.events.size).toBe(1);

    sink.failAfter = null;
    const retry = await handleWebhookPost({ headers: signed(body), rawBody: body }, cfg, TEST_SECRETS, sink);
    expect(retry).toMatchObject({ status: 200, duplicates: 1 });
    expect([...sink.events.keys()].sort()).toEqual(["wamid.FICTICIO_LOTE_0001", "wamid.FICTICIO_LOTE_0002"]);
  });

  it("un estado repetido no retrocede el estado y el sink recibe la actualización idempotente", async () => {
    const body = await loadFixture("webhook-status-read");
    const sink = new MemorySink();
    await handleWebhookPost({ headers: signed(body), rawBody: body }, cfg, TEST_SECRETS, sink);
    await handleWebhookPost({ headers: signed(body), rawBody: body }, cfg, TEST_SECRETS, sink);
    expect(sink.statuses.map((s) => s.status)).toEqual(["read", "read"]);
    expect(sink.events.size).toBe(0);
  });
});

describe("firma en el handler", () => {
  it("firma ausente: 401 y no se toca la base", async () => {
    const body = await loadFixture("webhook-text");
    const sink = new MemorySink();
    const res = await handleWebhookPost({ headers: {}, rawBody: body }, cfg, TEST_SECRETS, sink);
    expect(res).toEqual({ status: 401, reason: "SIGNATURE_MISSING" });
    expect(sink.events.size).toBe(0);
  });

  it("firma de otro secreto: 401 aunque la base esté caída (la firma se valida antes)", async () => {
    const body = await loadFixture("webhook-text");
    const sink = new MemorySink();
    sink.down = true;
    const res = await handleWebhookPost({ headers: signed(body, "OTRO-SECRETO-FALSO"), rawBody: body }, cfg, TEST_SECRETS, sink);
    expect(res.status).toBe(401);
  });

  it("cuerpo alterado tras firmar: 401", async () => {
    const body = await loadFixture("webhook-text");
    const sink = new MemorySink();
    const tampered = body.replace("10 puertas", "1000 puertas");
    const res = await handleWebhookPost({ headers: signed(body), rawBody: tampered }, cfg, TEST_SECRETS, sink);
    expect(res.status).toBe(401);
    expect(sink.events.size).toBe(0);
  });

  it("JSON inválido firmado: 400", async () => {
    const body = "{no-es-json";
    const res = await handleWebhookPost({ headers: signed(body), rawBody: body }, cfg, TEST_SECRETS, new MemorySink());
    expect(res).toEqual({ status: 400, reason: "JSON_INVALID" });
  });

  it("envelope inválido firmado: 400 y no se persiste nada", async () => {
    const body = JSON.stringify({ object: "whatsapp_business_account", entry: "no" });
    const sink = new MemorySink();
    const res = await handleWebhookPost({ headers: signed(body), rawBody: body }, cfg, TEST_SECRETS, sink);
    expect(res).toEqual({ status: 400, reason: "ENVELOPE_INVALID" });
    expect(sink.events.size).toBe(0);
  });

  it("cuerpo en bytes UTF-8 con acentos: la firma se verifica sobre esos bytes", async () => {
    const bytes = new TextEncoder().encode(await loadFixture("webhook-text"));
    const sink = new MemorySink();
    const res = await handleWebhookPost({ headers: signed(bytes), rawBody: bytes }, cfg, TEST_SECRETS, sink);
    expect(res.status).toBe(200);
    expect(sink.events.get("wamid.FICTICIO_TEXTO_0001")?.content).toEqual({
      type: "text",
      text: "Hola, quisiera una cotización de 10 puertas",
    });
  });
});

describe("verificación de suscripción en el handler", () => {
  it("devuelve el challenge con el token correcto", () => {
    expect(
      handleWebhookVerification(
        { "hub.mode": "subscribe", "hub.verify_token": TEST_SECRETS.verifyToken, "hub.challenge": "42" },
        TEST_SECRETS,
      ),
    ).toEqual({ status: 200, body: "42" });
  });

  it("token incorrecto: 403 sin challenge", () => {
    expect(
      handleWebhookVerification({ "hub.mode": "subscribe", "hub.verify_token": "x", "hub.challenge": "42" }, TEST_SECRETS),
    ).toEqual({ status: 403 });
  });
});
