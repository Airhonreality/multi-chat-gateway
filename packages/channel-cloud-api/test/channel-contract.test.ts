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
 * como hace packages/mock/test. La firma válida la inyecta este llamador: HMAC-SHA256 real del
 * cuerpo con el App Secret de prueba. El adaptador no recibe ningún trato especial; las firmas
 * falsas las rechaza la verificación de producción (ver signature.test.ts).
 *
 * El arnés solo completa conversationId en send(msg, {}), como haría el caso de uso real.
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

function harnessAdapter(config: CloudApiConfig) {
  const channel = new CloudApiChannel(config);
  return {
    provider: channel.provider,
    capabilities: channel.capabilities,
    verifyInbound(req: { headers: Record<string, string>; body: string }, s: CloudApiSecrets) {
      return channel.verifyInbound(req, s);
    },
    parseInbound: (payload: unknown) => channel.parseInbound(payload),
    send(msg: OutboundMessageV1, ctx: unknown) {
      const context = { organizationId: config.organizationId, actor: "human", conversationId: msg.conversationId, ...(ctx as object) };
      return channel.send(msg, context as SendContext);
    },
  };
}

const validFixtures = await validFixturePayloads();

const signRequest = (body: string) => computeSignature(TEST_SECRETS.appSecret, body);

// Escenario feliz: envío aceptado por Graph API simulada.
channelContract(
  () => harnessAdapter(makeConfig()),
  TEST_SECRETS,
  validFixtures,
  invalidFixtures,
  signRequest,
);

// Escenario de fallo de envío: Graph API responde 500 y la suite exige error clasificado.
describe("contrato con envío fallido (Graph 500)", () => {
  channelContract(
    () => harnessAdapter(makeConfig({ fetch: fakeFetch(500, { error: { message: "caída simulada", code: 1 } }) })),
    TEST_SECRETS,
    validFixtures,
    invalidFixtures,
    signRequest,
  );
});

// Escenario de fallo de red: sin respuesta del proveedor.
describe("contrato con red caída", () => {
  channelContract(
    () => harnessAdapter(makeConfig({ fetch: throwingFetch() })),
    TEST_SECRETS,
    validFixtures,
    invalidFixtures,
    signRequest,
  );
});

// Escenario de ventana cerrada: sin inbound en 24 h, la suite exige error tipado.
describe("contrato con ventana cerrada", () => {
  channelContract(
    () => harnessAdapter(makeConfig({ lastInboundAt: null })),
    TEST_SECRETS,
    validFixtures,
    invalidFixtures,
    signRequest,
  );
});
