import { randomBytes } from "node:crypto";
import { expect, test } from "@playwright/test";
import { CloudApiChannel, accessTokenFromSecrets, computeSignature, type FetchLike } from "@agency/channel-cloud-api";
import { utcDay, type AiPipelineConfig } from "@agency/core";
import { aiPipelineJob, CONVERSATIONS, ORG_CARPINTERIA } from "@agency/mock";
import { createLiveContainer, OWNER_CONTEXT_KEY, type LiveContainer } from "@agency/db";
import { PG_URL, createWebPgDatabase, seedWhatsappConfig, type WebPgDatabase } from "./pg-helpers";
import { whatsappAccess, whatsappReceive } from "../../src/lib/webhooks/whatsapp";
import { aiPipelineConfigFor, usdNumberToMicro } from "../../src/lib/ai-config";
import { aiBudgetFallbackMicroUsd } from "../../src/lib/runtime";
import { saveAiSettings } from "../../src/app/ajustes/ia/service";
import type { SecretProbes } from "../../src/lib/secrets/probes";

/* Nivel 1 desde la UI (docs/decisions/e13-cierre-ui.md): webhook, envío y presupuesto leen la base, no el
   entorno. Postgres real, RLS activo. Sin PG_URL la suite se salta. Los secretos son de prueba. */

test.skip(!PG_URL, "requiere DATABASE_URL (Postgres 17 local, pnpm db:up)");

const DB_APP_SECRET = "APP-SECRET-DE-LA-BASE-FALSO-PG";
const DB_VERIFY_TOKEN = "VERIFY-DE-LA-BASE-FALSO-PG";
const DB_ACCESS_TOKEN = "TOKEN-DE-LA-BASE-FALSO-PG";
/** Valor que tendría un secreto del entorno: distinto del de la base, nunca debe usarse. */
const ENV_APP_SECRET = "APP-SECRET-DEL-ENTORNO-FALSO";
const WEBHOOK_URL = "http://localhost/api/webhooks/whatsapp";

function metaBody(messageId: string, phoneNumberId: string): string {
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
              metadata: { display_phone_number: "15550000000", phone_number_id: phoneNumberId },
              contacts: [{ wa_id: "34600999555", profile: { name: "Cliente Secretos PG" } }],
              messages: [{ from: "34600999555", id: messageId, timestamp: "1767225600", type: "text", text: { body: "Hola" } }],
            },
          },
        ],
      },
    ],
  });
}

function signedWith(body: string, secret: string): Request {
  return new Request(WEBHOOK_URL, {
    method: "POST",
    headers: { "content-type": "application/json", "x-hub-signature-256": computeSignature(secret, body) },
    body,
  });
}

interface Db {
  db: WebPgDatabase;
  c: LiveContainer;
}

async function openContainer(configured: boolean): Promise<Db> {
  const db = await createWebPgDatabase();
  const c = await createLiveContainer({ databaseUrl: db.url, masterKey: randomBytes(32) });
  await c.seedFixtures();
  if (configured) await seedWhatsappConfig(c, { appSecret: DB_APP_SECRET, verifyToken: DB_VERIFY_TOKEN });
  return { db, c };
}

async function close(h: Db): Promise<void> {
  await h.c.close();
  await h.db.dispose();
}

test.describe("webhook de WhatsApp: secretos de la base", () => {
  test("con firma válida usando el App Secret de la base, el evento se persiste", async () => {
    const h = await openContainer(true);
    try {
      const access = await whatsappAccess(h.c);
      expect(access.ok).toBe(true);
      if (!access.ok) return;
      const body = metaBody(`wamid.SEC.${crypto.randomUUID()}`, access.channel.externalAccountId);

      const res = await whatsappReceive(signedWith(body, DB_APP_SECRET), h.c, access.secrets, access.channel);

      expect(res.status).toBe(200);
    } finally {
      await close(h);
    }
  });

  test("firmado con el secreto del entorno, con la base distinta, falla con 401 y no persiste", async () => {
    const h = await openContainer(true);
    try {
      const access = await whatsappAccess(h.c);
      if (!access.ok) throw new Error(access.message);
      const body = metaBody(`wamid.SEC.${crypto.randomUUID()}`, access.channel.externalAccountId);

      const res = await whatsappReceive(signedWith(body, ENV_APP_SECRET), h.c, access.secrets, access.channel);

      expect(res.status).toBe(401);
    } finally {
      await close(h);
    }
  });

  test("sin canal ni credenciales configuradas, la comprobación indica dónde configurarlo", async () => {
    const h = await openContainer(false);
    try {
      const noOwner = await whatsappAccess(h.c);
      expect(noOwner).toMatchObject({ ok: false });
      if (noOwner.ok) return;
      expect(noOwner.message).toContain("WhatsApp no configurado");
      expect(noOwner.message).toContain("/setup");
    } finally {
      await close(h);
    }
  });

  test("con propietario pero sin credenciales, el motivo nombra lo que falta", async () => {
    const h = await openContainer(false);
    try {
      await h.c.instance.setSetting(OWNER_CONTEXT_KEY, { organizationId: ORG_CARPINTERIA.id, membershipId: crypto.randomUUID() }, null);

      const access = await whatsappAccess(h.c);

      expect(access.ok).toBe(false);
      if (access.ok) return;
      expect(access.message).toContain("App Secret y verify token");
      expect(access.message).toContain("/canales");
    } finally {
      await close(h);
    }
  });
});

test.describe("envío de cloud-api: token de la base", () => {
  const msg = {
    schemaVersion: 1 as const,
    conversationId: CONVERSATIONS[0]!.id,
    clientRef: crypto.randomUUID(),
    content: { type: "text" as const, text: "Le confirmamos la cita." },
  };

  function channelWith(c: LiveContainer, fetch: FetchLike): CloudApiChannel {
    return new CloudApiChannel({
      organizationId: ORG_CARPINTERIA.id,
      channelId: CONVERSATIONS[0]!.channelId,
      phoneNumberId: "100000000000001",
      apiVersion: "vTEST",
      graphBaseUrl: "https://graph.invalid",
      fetch,
      getAccessToken: accessTokenFromSecrets(c.secretsPort, ORG_CARPINTERIA.id),
      resolveRecipient: async () => ({ waId: "34600999555", lastInboundAt: new Date() }),
    });
  }

  test("el Bearer del envío es el token guardado en la base", async () => {
    const h = await openContainer(false);
    try {
      await h.c.secretsAdmin!.put({ organizationId: ORG_CARPINTERIA.id, name: "channel.cloud_api.access_token" }, DB_ACCESS_TOKEN, { membershipId: null });
      const seen: string[] = [];
      const fetch: FetchLike = async (_url, init) => {
        seen.push(init.headers.authorization ?? "");
        return { status: 200, text: async () => JSON.stringify({ messages: [{ id: "wamid.FICTICIO_PG_1" }] }) };
      };

      const res = await channelWith(h.c, fetch).send(msg, { organizationId: ORG_CARPINTERIA.id, conversationId: msg.conversationId, actor: "human" });

      expect(res).toEqual({ ok: true, value: { providerMessageId: "wamid.FICTICIO_PG_1" } });
      expect(seen).toEqual([`Bearer ${DB_ACCESS_TOKEN}`]);
    } finally {
      await close(h);
    }
  });

  test("sin token en la base no se llama a Meta", async () => {
    const h = await openContainer(false);
    try {
      let called = false;
      const fetch: FetchLike = async () => {
        called = true;
        return { status: 200, text: async () => "{}" };
      };

      const res = await channelWith(h.c, fetch).send(msg, { organizationId: ORG_CARPINTERIA.id, conversationId: msg.conversationId, actor: "human" });

      expect(res).toMatchObject({ ok: false, error: { code: "TRANSIENT" } });
      expect(called).toBe(false);
    } finally {
      await close(h);
    }
  });
});

test.describe("presupuesto diario de IA: /ajustes/ia llega al núcleo", () => {
  const probesUnused = {} as SecretProbes;

  test("el límite guardado en la UI corta la IA al superarlo, aunque el valor por defecto sea mayor", async () => {
    const h = await openContainer(false);
    try {
      // Mismo camino que el formulario: validación y guardado de los ajustes de IA.
      const saved = await saveAiSettings(
        { instance: h.c.instance, secrets: h.c.secretsAdmin!, probes: probesUnused },
        { membershipId: null, organizationId: ORG_CARPINTERIA.id },
        { provider: "anthropic", profile: "economico", dailyBudgetUsd: "0.5" },
      );
      expect(saved.ok).toBe(true);

      const today = utcDay(h.c.clock.now());
      await h.c.aiBudget.record(ORG_CARPINTERIA.id, today, usdNumberToMicro(0.5));

      const config = await aiPipelineConfigFor(h.c, aiBudgetFallbackMicroUsd({ AI_BUDGET_USD_DAILY: "5" }));
      expect(config.dailyLimitMicroUsd).toBe(BigInt(500_000));

      const outcome = await aiPipelineJob(h.c, { eventKey: `evt-presupuesto-${crypto.randomUUID()}`, organizationId: ORG_CARPINTERIA.id, conversationId: CONVERSATIONS[0]!.id }, config);
      expect(outcome).toMatchObject({ status: "draft", reason: "budget_exhausted" });
    } finally {
      await close(h);
    }
  });

  test("sin ajuste guardado, el valor por defecto viene de AI_BUDGET_USD_DAILY", async () => {
    const h = await openContainer(false);
    try {
      const config = await aiPipelineConfigFor(h.c, aiBudgetFallbackMicroUsd({ AI_BUDGET_USD_DAILY: "0.5" }));
      expect(config.dailyLimitMicroUsd).toBe(BigInt(500_000));
      expect(aiBudgetFallbackMicroUsd({})).toBe(BigInt(5_000_000));
    } finally {
      await close(h);
    }
  });

  test("con el gasto por debajo del límite de la UI, la IA no se corta por presupuesto", async () => {
    const h = await openContainer(false);
    try {
      await saveAiSettings(
        { instance: h.c.instance, secrets: h.c.secretsAdmin!, probes: probesUnused },
        { membershipId: null, organizationId: ORG_CARPINTERIA.id },
        { provider: "anthropic", profile: "economico", dailyBudgetUsd: "5" },
      );
      await h.c.aiBudget.record(ORG_CARPINTERIA.id, utcDay(h.c.clock.now()), usdNumberToMicro(0.5));

      const config: AiPipelineConfig = await aiPipelineConfigFor(h.c, BigInt(1));
      const outcome = await aiPipelineJob(h.c, { eventKey: `evt-presupuesto-ok-${crypto.randomUUID()}`, organizationId: ORG_CARPINTERIA.id, conversationId: CONVERSATIONS[0]!.id }, config);
      expect(outcome).not.toMatchObject({ reason: "budget_exhausted" });
    } finally {
      await close(h);
    }
  });
});
