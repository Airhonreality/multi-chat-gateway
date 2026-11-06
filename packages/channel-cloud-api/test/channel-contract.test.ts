import { describe } from "vitest";
import { channelContract } from "@agency/contracts/test/channel-contract";
import type { ChannelProvider, OutboundMessageV1 } from "@agency/contracts";
import type { SendContext } from "@agency/core";
import { CloudApiChannel } from "../src/channel";
import type { CloudApiConfig, CloudApiSecrets } from "../src/types";
import { computeSignature } from "../src/signature";
import { TEST_SECRETS, fakeFetch, loadFixture, makeConfig, throwingFetch } from "./helpers";
import { JSON_FIXTURE_NAMES } from "./fixture-names";

/*
 * La suite de contrato compartida (packages/contracts/test/channel-contract.ts) se ejecuta aquí,
 * como hace packages/mock/test. Dos adaptaciones del arnés, sin tocar la suite ni el adaptador:
 *
 * 1. La suite marca una firma válida con el literal "sha256=valid". Un adaptador real no puede
 *    aceptarlo, así que el arnés sustituye ese marcador por la firma HMAC correcta del cuerpo.
 *    Cualquier otra firma se pasa tal cual: "sha256=tamperado" debe seguir rechazándose.
 * 2. La suite llama a send(msg, {}). El arnés completa conversationId desde el propio mensaje,
 *    como haría el caso de uso real.
 */

async function validFixturePayloads() {
  const out: Array<{ provider: ChannelProvider; payload: unknown }> = [];
  for (const name of JSON_FIXTURE_NAMES) {
    out.push({ provider: "cloud-api", payload: JSON.parse(await loadFixture(name)) });
  }
  return out;
}

const invalidFixtures: Array<{ provider: ChannelProvider; payload: unknown }> = [
  { provider: "cloud-api", payload: { object: "whatsapp_business_account", entry: "no-es-un-arreglo" } },
  {
    provider: "cloud-api",
    payload: {
      object: "whatsapp_business_account",
      entry: [
        {
          id: "100000000000000",
          changes: [
            {
              field: "messages",
              value: {
                metadata: { phone_number_id: "100000000000001" },
                messages: [{ from: "5550000001", timestamp: "1767225600", type: "text", text: { body: "sin id" } }],
              },
            },
          ],
        },
      ],
    },
  },
  {
    provider: "cloud-api",
    payload: {
      object: "whatsapp_business_account",
      entry: [
        {
          id: "100000000000000",
          changes: [
            {
              field: "messages",
              value: {
                metadata: { phone_number_id: "100000000000001" },
                messages: [{ from: "5550000001", id: "wamid.FICTICIO_X", timestamp: "1767225600", type: "text" }],
              },
            },
          ],
        },
      ],
    },
  },
];

function harnessAdapter(config: CloudApiConfig, secrets: CloudApiSecrets) {
  const channel = new CloudApiChannel(config);
  return {
    provider: channel.provider,
    capabilities: channel.capabilities,
    verifyInbound(req: { headers: Record<string, string>; body: string }, s: CloudApiSecrets) {
      const headers = { ...req.headers };
      if (headers["x-hub-signature-256"] === "sha256=valid") {
        headers["x-hub-signature-256"] = computeSignature(secrets.appSecret, req.body);
      }
      return channel.verifyInbound({ headers, body: req.body }, s);
    },
    parseInbound: (payload: unknown) => channel.parseInbound(payload),
    send(msg: OutboundMessageV1, ctx: unknown) {
      const context = { organizationId: config.organizationId, actor: "human", conversationId: msg.conversationId, ...(ctx as object) };
      return channel.send(msg, context as SendContext);
    },
  };
}

const validFixtures = await validFixturePayloads();

// Escenario feliz: envío aceptado por Graph API simulada.
channelContract(
  (s) => harnessAdapter(makeConfig(), s),
  TEST_SECRETS,
  validFixtures,
  invalidFixtures,
);

// Escenario de fallo de envío: Graph API responde 500 y la suite exige error clasificado.
describe("contrato con envío fallido (Graph 500)", () => {
  channelContract(
    (s) => harnessAdapter(makeConfig({ fetch: fakeFetch(500, { error: { message: "caída simulada", code: 1 } }) }), s),
    TEST_SECRETS,
    validFixtures,
    invalidFixtures,
  );
});

// Escenario de fallo de red: sin respuesta del proveedor.
describe("contrato con red caída", () => {
  channelContract(
    (s) => harnessAdapter(makeConfig({ fetch: throwingFetch() }), s),
    TEST_SECRETS,
    validFixtures,
    invalidFixtures,
  );
});

// Escenario de ventana cerrada: sin inbound en 24 h, la suite exige error tipado.
describe("contrato con ventana cerrada", () => {
  channelContract(
    (s) => harnessAdapter(makeConfig({ lastInboundAt: null }), s),
    TEST_SECRETS,
    validFixtures,
    invalidFixtures,
  );
});
