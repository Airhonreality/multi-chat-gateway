import { expect, test } from "@playwright/test";
import { computeSignature } from "@agency/channel-cloud-api";
import { MockContainer, CHANNELS } from "@agency/mock";
import { channelIdentityId } from "@agency/core";
import { E2E_SERVERS } from "./helpers";
import {
  whatsappChannelOf,
  whatsappReceive,
  whatsappSecretsFromEnv,
  whatsappVerify,
} from "../../src/lib/webhooks/whatsapp";

/* E7 · webhook de WhatsApp: firma, suscripción, persistencia idempotente y 503 ante fallo.
   Las pruebas de persistencia llaman a la lógica de la ruta con un contenedor mock en proceso.
   Los secretos son de prueba y no existen fuera de este archivo. */

const APP_SECRET = "test-app-secret-e7-no-real";
const VERIFY_TOKEN = "test-verify-token-e7-no-real";
const secrets = { appSecret: APP_SECRET, verifyToken: VERIFY_TOKEN };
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
    const noEnv = await whatsappReceive(signedPost(body), c, whatsappSecretsFromEnv({}));

    expect(unsigned.status).toBe(401);
    expect(forged.status).toBe(401);
    expect(wrongFormat.status).toBe(401);
    expect(noEnv.status).toBe(401);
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

    const noEnv = whatsappVerify(
      new URL(`${WEBHOOK_URL}?hub.mode=subscribe&hub.verify_token=&hub.challenge=1`),
      whatsappSecretsFromEnv({}),
    );
    expect(noEnv.status).toBe(403);
  });
});

test.describe("E7 · ruta HTTP del webhook (servidor base, mock)", () => {
  test("GET de suscripción devuelve el challenge con el token del entorno de prueba", async ({ request }) => {
    const res = await request.get(
      `${E2E_SERVERS.base}/api/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=e2e-verify-token&hub.challenge=abc123`,
    );
    expect(res.status()).toBe(200);
    expect(await res.text()).toBe("abc123");
  });

  test("GET con token incorrecto responde 403", async ({ request }) => {
    const res = await request.get(
      `${E2E_SERVERS.base}/api/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=mal&hub.challenge=abc123`,
    );
    expect(res.status()).toBe(403);
  });

  test("POST sin firma responde 401", async ({ request }) => {
    const res = await request.post(`${E2E_SERVERS.base}/api/webhooks/whatsapp`, {
      headers: { "content-type": "application/json" },
      data: metaBody("wamid.TEST.http-401"),
    });
    expect(res.status()).toBe(401);
  });
});
