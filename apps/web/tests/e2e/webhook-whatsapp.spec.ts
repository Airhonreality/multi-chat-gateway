import { expect, test } from "@playwright/test";
import { computeSignature } from "@agency/channel-cloud-api";
import { MockContainer, CHANNELS, type InProcessJobPort } from "@agency/mock";
import { AI_RUN_REQUESTED_EVENT, aiRunEventIdOf, channelIdentityId, type Message } from "@agency/core";
import { E2E_SERVERS } from "./helpers";
import {
  whatsappChannelOf,
  whatsappReceive,
  whatsappVerify,
} from "../../src/lib/webhooks/whatsapp";

/* E7 · webhook de WhatsApp: firma, suscripción, persistencia idempotente y 503 ante fallo.
   Las pruebas de persistencia llaman a la lógica de la ruta con un contenedor mock en proceso.
   Los secretos son de prueba y no existen fuera de este archivo. */

const APP_SECRET = "test-app-secret-e7-no-real";
const VERIFY_TOKEN = "test-verify-token-e7-no-real";
const secrets = { appSecret: APP_SECRET, verifyToken: VERIFY_TOKEN };
/** Sin credenciales: el webhook falla cerrado (401 en POST, 403 en GET). Nunca se leen del entorno. */
const NO_SECRETS = { appSecret: "", verifyToken: "" };
const WEBHOOK_URL = "http://localhost/api/webhooks/whatsapp";
const WA_ID = "34600999001";

const channel = whatsappChannelOf(CHANNELS);

function metaBody(messageId: string, text = "Hola, ¿tienen plazo de entrega?"): string {
  return JSON.stringify({
    object: "whatsapp_business_account",
    entry: [
      {
        id: "100000000000000",
        changes: [
          {
            field: "messages",
            value: {
              messaging_product: "whatsapp",
              metadata: { display_phone_number: "15550000000", phone_number_id: channel.externalAccountId },
              contacts: [{ wa_id: WA_ID, profile: { name: "Cliente Webhook" } }],
              messages: [{ from: WA_ID, id: messageId, timestamp: "1767225600", type: "text", text: { body: text } }],
            },
          },
        ],
      },
    ],
  });
}

function post(body: string, headers: Record<string, string> = {}): Request {
  return new Request(WEBHOOK_URL, { method: "POST", headers: { "content-type": "application/json", ...headers }, body });
}

function signedPost(body: string, secret = APP_SECRET): Request {
  return post(body, { "x-hub-signature-256": computeSignature(secret, body) });
}

async function newContainer(): Promise<MockContainer> {
  const c = new MockContainer();
  await c.seedFixtures();
  return c;
}

/** Mensajes entrantes persistidos del contacto de la prueba. */
async function inboundCount(c: MockContainer): Promise<number> {
  const conv = await c.conversations.findByChannelIdentity(channel.id, channelIdentityId(channel.organizationId, WA_ID));
  if (!conv) return 0;
  const messages = await c.messages.findByConversation(conv.id, channel.organizationId);
  return messages.filter((m) => m.direction === "inbound").length;
}

test.describe("E7 · webhook de WhatsApp (en proceso)", () => {
  test("(a) POST sin firma, con firma falsa o sin App Secret configurado responde 401 y no persiste", async () => {
    const c = await newContainer();
    const body = metaBody("wamid.TEST.a1");
    const before = await inboundCount(c);

    const unsigned = await whatsappReceive(post(body), c, secrets);
    const forged = await whatsappReceive(signedPost(body, "otro-secreto-no-es-el-real"), c, secrets);
    const wrongFormat = await whatsappReceive(post(body, { "x-hub-signature-256": "sha256=valid" }), c, secrets);
    const noSecrets = await whatsappReceive(signedPost(body), c, NO_SECRETS);

    expect(unsigned.status).toBe(401);
    expect(forged.status).toBe(401);
    expect(wrongFormat.status).toBe(401);
    expect(noSecrets.status).toBe(401);
    expect(await inboundCount(c)).toBe(before);
  });

  test("(b) POST con firma válida persiste el mensaje entrante", async () => {
    const c = await newContainer();
    const before = await inboundCount(c);

    const res = await whatsappReceive(signedPost(metaBody("wamid.TEST.b1")), c, secrets);

    expect(res.status).toBe(200);
    expect(await inboundCount(c)).toBe(before + 1);
  });

  test("(c) el mismo POST reenviado por Meta no duplica el mensaje", async () => {
    const c = await newContainer();
    const body = metaBody("wamid.TEST.c1");
    const before = await inboundCount(c);

    const first = await whatsappReceive(signedPost(body), c, secrets);
    const replay = await whatsappReceive(signedPost(body), c, secrets);

    expect(first.status).toBe(200);
    expect(replay.status).toBe(200);
    expect(await inboundCount(c)).toBe(before + 1);
  });

  test("(d) si la persistencia lanza responde 503 y el reintento de Meta persiste una sola vez", async () => {
    const c = await newContainer();
    const body = metaBody("wamid.TEST.d1");
    const before = await inboundCount(c);
    const original = c.inboundEvents.insertIdempotent.bind(c.inboundEvents);
    c.inboundEvents.insertIdempotent = async () => {
      throw new Error("base de datos no disponible");
    };

    const failed = await whatsappReceive(signedPost(body), c, secrets);
    expect(failed.status).toBe(503);
    expect(await inboundCount(c)).toBe(before);

    c.inboundEvents.insertIdempotent = original;
    const retry = await whatsappReceive(signedPost(body), c, secrets);
    expect(retry.status).toBe(200);
    expect(await inboundCount(c)).toBe(before + 1);
  });

  test("(e) GET con el verify token correcto devuelve el challenge y con otro token responde 403", async () => {
    const ok = whatsappVerify(
      new URL(`${WEBHOOK_URL}?hub.mode=subscribe&hub.verify_token=${VERIFY_TOKEN}&hub.challenge=1158201444`),
      secrets,
    );
    expect(ok.status).toBe(200);
    expect(await ok.text()).toBe("1158201444");

    const wrongToken = whatsappVerify(
      new URL(`${WEBHOOK_URL}?hub.mode=subscribe&hub.verify_token=otro&hub.challenge=1`),
      secrets,
    );
    expect(wrongToken.status).toBe(403);

    const wrongMode = whatsappVerify(
      new URL(`${WEBHOOK_URL}?hub.mode=unsubscribe&hub.verify_token=${VERIFY_TOKEN}&hub.challenge=1`),
      secrets,
    );
    expect(wrongMode.status).toBe(403);

    const noSecrets = whatsappVerify(
      new URL(`${WEBHOOK_URL}?hub.mode=subscribe&hub.verify_token=&hub.challenge=1`),
      NO_SECRETS,
    );
    expect(noSecrets.status).toBe(403);
  });
});

test.describe("E7 · ruta HTTP del webhook (servidor base, mock)", () => {
  // El servidor de mock no tiene secretos configurados (no hay /canales con base): el webhook debe
  // responder 503 con el motivo, no 401 ni 403 silenciosos. Las pruebas de firma y de verify token
  // con secretos de la base están en webhook-live-pg.spec.ts y secretos-canales-pg.spec.ts.
  test("GET de suscripción sin canal configurado responde 503 con el motivo", async ({ request }) => {
    const res = await request.get(
      `${E2E_SERVERS.base}/api/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=cualquiera&hub.challenge=abc123`,
    );
    expect(res.status()).toBe(503);
    expect(await res.text()).toContain("WhatsApp no configurado");
  });

  test("POST sin canal configurado responde 503 con el motivo, no 401", async ({ request }) => {
    const res = await request.post(`${E2E_SERVERS.base}/api/webhooks/whatsapp`, {
      headers: { "content-type": "application/json" },
      data: metaBody("wamid.TEST.http-503"),
    });
    expect(res.status()).toBe(503);
    expect(await res.text()).toContain("/canales");
  });
});

/* E7 · disparo de IA por mensaje entrante y estados de entrega (en proceso). */

function statusBody(providerMessageId: string, status: string, errorCode?: number): string {
  const statusEntry: Record<string, unknown> = {
    id: providerMessageId,
    status,
    timestamp: "1767225660",
    recipient_id: WA_ID,
  };
  if (errorCode !== undefined) statusEntry.errors = [{ code: errorCode, title: "rechazado" }];
  return JSON.stringify({
    object: "whatsapp_business_account",
    entry: [
      {
        id: "100000000000000",
        changes: [
          {
            field: "messages",
            value: {
              messaging_product: "whatsapp",
              metadata: { display_phone_number: "15550000000", phone_number_id: channel.externalAccountId },
              statuses: [statusEntry],
            },
          },
        ],
      },
    ],
  });
}

/** Conversación del contacto de prueba; si aún no existe, la crea con un mensaje entrante. */
async function contactConversation(c: MockContainer) {
  let conv = await c.conversations.findByChannelIdentity(channel.id, channelIdentityId(channel.organizationId, WA_ID));
  if (!conv) {
    await whatsappReceive(signedPost(metaBody(`wamid.SEED.${crypto.randomUUID()}`)), c, secrets);
    conv = await c.conversations.findByChannelIdentity(channel.id, channelIdentityId(channel.organizationId, WA_ID));
  }
  if (!conv) throw new Error("no se pudo crear la conversación de prueba");
  return conv;
}

/** Mensaje saliente con id de proveedor, como lo deja el relay tras un envío correcto. */
async function seedOutbound(c: MockContainer, providerMessageId: string, status: Message["status"] = "sent"): Promise<Message> {
  const conv = await contactConversation(c);
  const message: Message = {
    id: crypto.randomUUID(),
    organizationId: channel.organizationId,
    conversationId: conv.id,
    seq: 99,
    direction: "outbound",
    authorType: "human",
    authorMembershipId: null,
    aiRunId: null,
    contentType: "text",
    body: "Le atendemos en breve.",
    content: { type: "text", text: "Le atendemos en breve." },
    status,
    providerMessageId,
    clientRef: crypto.randomUUID(),
    error: null,
    sentAt: new Date(),
    deliveredAt: null,
    readAt: null,
    createdAt: new Date(),
  };
  await c.messages.save(message);
  return message;
}

async function messageById(c: MockContainer, id: string): Promise<Message> {
  const found = await c.messages.findById(id, channel.organizationId);
  if (!found) throw new Error("mensaje no encontrado");
  return found;
}

function aiRunEvents(c: MockContainer) {
  return (c.jobs as InProcessJobPort).getEmitted().filter((e) => e.name === AI_RUN_REQUESTED_EVENT);
}

test.describe("E7 · disparo de IA por mensaje entrante (en proceso)", () => {
  test("con la IA activa, un mensaje entrante emite ai.run.requested una vez y el reenvío no emite otra", async () => {
    const c = await newContainer();
    await whatsappReceive(signedPost(metaBody("wamid.TEST.ai1")), c, secrets);
    const conv = await contactConversation(c);
    expect(await c.conversations.setAutomodeIfVersion(conv.id, channel.organizationId, conv.version, "AI_ON", "prueba")).not.toBeNull();

    const body = metaBody("wamid.TEST.ai2");
    const first = await whatsappReceive(signedPost(body), c, secrets);
    const replay = await whatsappReceive(signedPost(body), c, secrets);

    expect(first.status).toBe(200);
    expect(replay.status).toBe(200);
    const runs = aiRunEvents(c);
    expect(runs).toHaveLength(1);
    const messages = await c.messages.findByConversation(conv.id, channel.organizationId);
    const inbound = messages.find((m) => m.providerMessageId === "wamid.TEST.ai2");
    expect(runs[0]?.id).toBe(aiRunEventIdOf(inbound!.id));
  });

  test("con la IA desactivada (HUMAN) un mensaje entrante no emite ai.run.requested", async () => {
    const c = await newContainer();
    const res = await whatsappReceive(signedPost(metaBody("wamid.TEST.human1")), c, secrets);
    expect(res.status).toBe(200);
    expect(aiRunEvents(c)).toHaveLength(0);
  });
});

test.describe("E7 · estados de entrega (en proceso)", () => {
  test("sent -> delivered -> read se aplica y deja las marcas de tiempo", async () => {
    const c = await newContainer();
    const out = await seedOutbound(c, "wamid.OUT.1", "sent");

    expect((await whatsappReceive(signedPost(statusBody("wamid.OUT.1", "delivered")), c, secrets)).status).toBe(200);
    expect(await messageById(c, out.id)).toMatchObject({ status: "delivered" });
    expect((await whatsappReceive(signedPost(statusBody("wamid.OUT.1", "read")), c, secrets)).status).toBe(200);
    const read = await messageById(c, out.id);
    expect(read.status).toBe("read");
    expect(read.readAt).not.toBeNull();
    expect(read.deliveredAt).not.toBeNull();
  });

  test("read -> delivered llegado tarde no retrocede y responde 200", async () => {
    const c = await newContainer();
    const out = await seedOutbound(c, "wamid.OUT.2", "read");

    const res = await whatsappReceive(signedPost(statusBody("wamid.OUT.2", "delivered")), c, secrets);

    expect(res.status).toBe(200);
    expect((await messageById(c, out.id)).status).toBe("read");
  });

  test("un estado de un mensaje desconocido responde 200 sin error", async () => {
    const c = await newContainer();
    const res = await whatsappReceive(signedPost(statusBody("wamid.NO-EXISTE", "read")), c, secrets);
    expect(res.status).toBe(200);
  });

  test("failed marca el mensaje como fallido con el código del proveedor, visible en la conversación", async () => {
    const c = await newContainer();
    const out = await seedOutbound(c, "wamid.OUT.3", "sent");

    const res = await whatsappReceive(signedPost(statusBody("wamid.OUT.3", "failed", 131026)), c, secrets);

    expect(res.status).toBe(200);
    const failed = await messageById(c, out.id);
    expect(failed.status).toBe("failed");
    expect(failed.error).toMatchObject({ code: "131026" });
    const conv = await contactConversation(c);
    const visible = (await c.messages.findByConversation(conv.id, channel.organizationId)).find((m) => m.id === out.id);
    expect(visible?.status).toBe("failed");
  });
});
