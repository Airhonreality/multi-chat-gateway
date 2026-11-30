import { describe, expect, it } from "vitest";
import type { OutboundMessageV1 } from "@agency/contracts";
import type { SecretsPort } from "@agency/core";
import { CloudApiChannel } from "../src/channel";
import { accessTokenFromSecrets, CLOUD_API_ACCESS_TOKEN_SECRET } from "../src/credentials";
import { CONVERSATION_ID, FakeCall, fakeFetch, makeConfig, ORG_ID } from "./helpers";

/* El token de envío sale del puerto de secretos del canal (nivel 1), no del entorno. */

const ctx = { organizationId: ORG_ID, conversationId: CONVERSATION_ID, actor: "human" as const };
const msg: OutboundMessageV1 = {
  schemaVersion: 1,
  conversationId: CONVERSATION_ID,
  clientRef: "00000000-0000-4000-8000-0000000000e9",
  content: { type: "text", text: "Hola." },
};

/** Puerto de secretos en memoria; registra las lecturas para comprobar la clave pedida. */
function portWith(values: Record<string, string>, reads: Array<{ organizationId: string; name: string }>): SecretsPort {
  return {
    async get(ref) {
      reads.push(ref);
      const value = values[ref.name];
      if (value === undefined) throw new Error(`Secreto no configurado: ${ref.name}`);
      return value;
    },
  };
}

describe("token de envío desde el puerto de secretos", () => {
  it("el Bearer del envío es el valor del secreto de la organización, no el del entorno", async () => {
    const reads: Array<{ organizationId: string; name: string }> = [];
    const calls: FakeCall[] = [];
    const port = portWith({ [CLOUD_API_ACCESS_TOKEN_SECRET]: "TOKEN-DE-LA-BASE-FALSO" }, reads);
    const cfg = {
      ...makeConfig({ fetch: fakeFetch(200, { messages: [{ id: "wamid.FICTICIO_CRED_1" }] }, calls) }),
      getAccessToken: accessTokenFromSecrets(port, ORG_ID),
    };
    const channel = new CloudApiChannel(cfg);

    const res = await channel.send(msg, ctx);

    expect(res).toEqual({ ok: true, value: { providerMessageId: "wamid.FICTICIO_CRED_1" } });
    expect(calls[0]!.headers.authorization).toBe("Bearer TOKEN-DE-LA-BASE-FALSO");
    expect(reads).toEqual([{ organizationId: ORG_ID, name: CLOUD_API_ACCESS_TOKEN_SECRET }]);
  });

  it("sin secreto guardado no se llama a Meta y el envío es transitorio", async () => {
    const calls: FakeCall[] = [];
    const port = portWith({}, []);
    const cfg = { ...makeConfig({ fetch: fakeFetch(200, { messages: [{ id: "wamid.NO" }] }, calls) }), getAccessToken: accessTokenFromSecrets(port, ORG_ID) };

    const res = await new CloudApiChannel(cfg).send(msg, ctx);

    expect(res).toEqual({ ok: false, error: { code: "TRANSIENT", message: "token no disponible en este momento", retryable: true } });
    expect(calls).toHaveLength(0);
  });
});
