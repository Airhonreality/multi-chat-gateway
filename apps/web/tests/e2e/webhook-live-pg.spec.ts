import { randomBytes } from "node:crypto";
import { expect, test } from "@playwright/test";
import { computeSignature } from "@agency/channel-cloud-api";
import { AI_RUN_REQUESTED_EVENT, channelIdentityId, ok, relayOutbox, type ChannelPort, type Message } from "@agency/core";
import { CHANNELS, ORG_CARPINTERIA, type InProcessJobPort } from "@agency/mock";
import { createLiveContainer, type LiveContainer } from "@agency/db";
import { PG_URL, createWebPgDatabase, seedWhatsappConfig, type WebPgDatabase } from "./pg-helpers";
import { whatsappChannelOf, whatsappReceive } from "../../src/lib/webhooks/whatsapp";

/* E7 · webhook de WhatsApp contra Postgres real (contenedor live, RLS activo). Requiere DATABASE_URL;
   sin ella la suite se salta. Cada prueba trabaja en una base temporal propia (pg-helpers.ts).
   Los secretos son de prueba y no existen fuera de este archivo. */

test.skip(!PG_URL, "requiere DATABASE_URL (Postgres 17 local, pnpm db:up)");

const APP_SECRET = "test-app-secret-e7-pg-no-real";
const secrets = { appSecret: APP_SECRET, verifyToken: "test-verify-token-e7-pg-no-real" };
/** Sin credenciales: el webhook falla cerrado. */
const NO_SECRETS = { appSecret: "", verifyToken: "" };
const WEBHOOK_URL = "http://localhost/api/webhooks/whatsapp";
const WA_ID = "34600999077";
const channel = whatsappChannelOf(CHANNELS);

function metaBody(messageId: string): string {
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
              contacts: [{ wa_id: WA_ID, profile: { name: "Cliente Webhook PG" } }],
              messages: [{ from: WA_ID, id: messageId, timestamp: "1767225600", type: "text", text: { body: "Hola" } }],
            },
          },
        ],
      },
    ],
  });
}

function statusBody(providerMessageId: string, status: string): string {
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
              statuses: [{ id: providerMessageId, status, timestamp: "1767225660", recipient_id: WA_ID }],
            },
          },
        ],
      },
    ],
  });
}

function signed(body: string): Request {
  return new Request(WEBHOOK_URL, {
    method: "POST",
    headers: { "content-type": "application/json", "x-hub-signature-256": computeSignature(APP_SECRET, body) },
    body,
  });
}

interface Harness {
  db: WebPgDatabase;
  c: LiveContainer;
  /** Crea la conversación del contacto con un inbound y deja un saliente con id de proveedor. */
  seedOutbound(providerMessageId: string, status: Message["status"]): Promise<Message>;
  messageById(id: string): Promise<Message>;
}

async function harness(): Promise<Harness> {
  const db = await createWebPgDatabase();
  const c = await createLiveContainer({ databaseUrl: db.url, masterKey: randomBytes(32) });
  await c.seedFixtures();
  await seedWhatsappConfig(c, secrets);
  return {
    db,
    c,
    async seedOutbound(providerMessageId, status) {
      const inbound = await whatsappReceive(signed(metaBody(`wamid.IN.${providerMessageId}`)), c, secrets);
      expect(inbound.status).toBe(200);
      const conv = await c.conversations.findByChannelIdentity(channel.id, channelIdentityId(ORG_CARPINTERIA.id, WA_ID));
      if (!conv) throw new Error("no se creó la conversación del contacto");
      const message: Message = {
        id: crypto.randomUUID(),
        organizationId: ORG_CARPINTERIA.id,
        conversationId: conv.id,
        seq: conv.lastSeq + 1,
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
    },
    async messageById(id) {
      const found = await c.messages.findById(id, ORG_CARPINTERIA.id);
      if (!found) throw new Error("mensaje no encontrado");
      return found;
    },
  };
}

async function dispose(h: Harness): Promise<void> {
  await h.c.close();
  await h.db.dispose();
}

test.describe("E7 · estados de entrega contra Postgres real", () => {
  test("sent -> delivered -> read se aplica y deja las marcas de tiempo en la base", async () => {
    const h = await harness();
    try {
      const out = await h.seedOutbound(`wamid.PG.${crypto.randomUUID()}`, "sent");

      const delivered = await whatsappReceive(signed(statusBody(out.providerMessageId!, "delivered")), h.c, secrets);
      expect(delivered.status).toBe(200);
      expect(await h.messageById(out.id)).toMatchObject({ status: "delivered" });

      const read = await whatsappReceive(signed(statusBody(out.providerMessageId!, "read")), h.c, secrets);
      expect(read.status).toBe(200);
      const final = await h.messageById(out.id);
      expect(final.status).toBe("read");
      expect(final.deliveredAt).not.toBeNull();
      expect(final.readAt).not.toBeNull();
    } finally {
      await dispose(h);
    }
  });

  test("read -> delivered llegado tarde no retrocede y responde 200", async () => {
    const h = await harness();
    try {
      const out = await h.seedOutbound(`wamid.PG.${crypto.randomUUID()}`, "sent");
      expect((await whatsappReceive(signed(statusBody(out.providerMessageId!, "read")), h.c, secrets)).status).toBe(200);

      const late = await whatsappReceive(signed(statusBody(out.providerMessageId!, "delivered")), h.c, secrets);

      expect(late.status).toBe(200);
      expect((await h.messageById(out.id)).status).toBe("read");
    } finally {
      await dispose(h);
    }
  });

  test("el mismo estado reenviado por Meta no cambia nada y responde 200", async () => {
    const h = await harness();
    try {
      const out = await h.seedOutbound(`wamid.PG.${crypto.randomUUID()}`, "sent");
      const body = statusBody(out.providerMessageId!, "delivered");
      expect((await whatsappReceive(signed(body), h.c, secrets)).status).toBe(200);
      const first = await h.messageById(out.id);

      expect((await whatsappReceive(signed(body), h.c, secrets)).status).toBe(200);

      expect(await h.messageById(out.id)).toMatchObject({ status: "delivered", deliveredAt: first.deliveredAt });
    } finally {
      await dispose(h);
    }
  });

  test("un estado sin mensaje local responde 200 y no crea nada", async () => {
    const h = await harness();
    try {
      expect((await whatsappReceive(signed(statusBody("wamid.PG.NO-EXISTE", "read")), h.c, secrets)).status).toBe(200);
      expect((h.c.jobs as InProcessJobPort).getEmitted().filter((e) => e.name === AI_RUN_REQUESTED_EVENT)).toHaveLength(0);
    } finally {
      await dispose(h);
    }
  });
});

test.describe("E7 · carrera de recibos", () => {
  // Meta puede entregar `delivered` antes de que el relay guarde el wamid del envío. El recibo se guarda
  // como pendiente (applyDeliveryStatus -> outcome "pending") y el relay lo aplica al guardar el wamid
  // dentro de su unidad de trabajo (drainPendingReceipts). Ver docs/decisions/e5-base-de-datos.md, §13.
  test("un estado que llega antes del wamid se aplica cuando el relay guarda el wamid", async () => {
    const h = await harness();
    try {
      const inbound = await whatsappReceive(signed(metaBody(`wamid.IN.race-${crypto.randomUUID()}`)), h.c, secrets);
      expect(inbound.status).toBe(200);
      const conv = await h.c.conversations.findByChannelIdentity(channel.id, channelIdentityId(ORG_CARPINTERIA.id, WA_ID));
      if (!conv) throw new Error("no se creó la conversación del contacto");

      // Mensaje en cola con su entrada de outbox, como lo deja dispatchMessage.
      const id = crypto.randomUUID();
      const clientRef = crypto.randomUUID();
      const queued: Message = {
        id,
        organizationId: ORG_CARPINTERIA.id,
        conversationId: conv.id,
        seq: conv.lastSeq + 1,
        direction: "outbound",
        authorType: "human",
        authorMembershipId: null,
        aiRunId: null,
        contentType: "text",
        body: "Respuesta en vuelo",
        content: { type: "text", text: "Respuesta en vuelo" },
        status: "queued",
        providerMessageId: null,
        clientRef,
        error: null,
        sentAt: null,
        deliveredAt: null,
        readAt: null,
        createdAt: new Date(),
      };
      await h.c.messages.save(queued);
      await h.c.outbox.insert({
        organizationId: ORG_CARPINTERIA.id,
        aggregateType: "message",
        aggregateId: id,
        kind: "message.send",
        payload: { schemaVersion: 1, conversationId: conv.id, clientRef, content: queued.content },
        dedupeKey: `message.send:${id}`,
        status: "pending",
        attempts: 0,
        nextAttemptAt: new Date(Date.now() - 60_000),
        claimedBy: null,
        claimedUntil: null,
        lastError: null,
      });

      const wamid = `wamid.PG.race-${crypto.randomUUID()}`;
      // El canal entrega el recibo mientras el relay espera la respuesta de send, es decir, antes de que
      // el relay guarde el wamid. Después devuelve el wamid.
      const relayChannel = {
        id: "race-channel",
        send: async () => {
          const early = await whatsappReceive(signed(statusBody(wamid, "delivered")), h.c, secrets);
          expect(early.status).toBe(200);
          return ok({ providerMessageId: wamid });
        },
        recordInbound: () => undefined,
      } as unknown as ChannelPort;

      const relay = await relayOutbox({ workerId: "e2e-race", limit: 10 }, { ...h.c, channel: relayChannel });
      expect(relay.ok).toBe(true);

      expect(await h.messageById(id)).toMatchObject({ status: "delivered", providerMessageId: wamid });
      expect(await h.c.receipts.takePending(ORG_CARPINTERIA.id, wamid)).toEqual([]);
    } finally {
      await dispose(h);
    }
  });
});

test("sin credenciales, el webhook falla cerrado también con la base live", async () => {
  const h = await harness();
  try {
    const res = await whatsappReceive(signed(metaBody(`wamid.PG.${crypto.randomUUID()}`)), h.c, NO_SECRETS);
    expect(res.status).toBe(401);
  } finally {
    await dispose(h);
  }
});
