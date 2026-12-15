import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { OutboundMessageV1 } from "@agency/contracts";
import type { SendContext } from "@agency/core";
import { DevSecretsPort, SimulatedDataSource, SimulatedDocumentSearch, SimulatedLLM } from "@agency/mock";
import { type DbClient } from "../src/connection";
import { createLiveContainer, type LiveContainer } from "../src/live-container";
import { DisabledSimulatedLLM, UnavailableDataSource, UnavailableDocumentSearch } from "../src/real-mode-ports";
import { createConversation, openMigrated } from "./helpers";

/* Modo real (DATA_MODE=live, realMode): ningún simulador responde por el contenedor. */

function outbound(conversationId: string): OutboundMessageV1 {
  return { schemaVersion: 1, conversationId, clientRef: randomUUID(), content: { type: "text", text: "hola" } };
}

describe("modo real: envíos sin simulador", () => {
  let client: DbClient | undefined;

  afterEach(async () => {
    await client?.close();
    client = undefined;
    vi.restoreAllMocks();
  });

  it("canal sin adaptador real: error 'canal no disponible' y nunca un id sim-msg-", async () => {
    client = await openMigrated();
    const c: LiveContainer = await createLiveContainer({ pglite: client, secrets: new DevSecretsPort(), realMode: true });
    const s = await createConversation(client);
    const ctx: SendContext = { organizationId: s.orgId, conversationId: s.conversationId, actor: "human", expectedVersion: null };
    const result = await c.channel.send(outbound(s.conversationId), ctx);
    expect(result).toEqual({
      ok: false,
      error: { code: "CHANNEL_UNAVAILABLE", message: "canal no disponible", retryable: false },
    });
  });

  it("fuera de modo real el mismo envío sigue en el simulador (fixtures y pruebas)", async () => {
    client = await openMigrated();
    const c = await createLiveContainer({ pglite: client, secrets: new DevSecretsPort() });
    const s = await createConversation(client);
    const ctx: SendContext = { organizationId: s.orgId, conversationId: s.conversationId, actor: "human", expectedVersion: null };
    const result = await c.channel.send(outbound(s.conversationId), ctx);
    expect(result.ok && result.value.providerMessageId).toMatch(/^sim-msg-/);
  });
});

describe("modo real: IA, documentos y fuente de datos", () => {
  let client: DbClient | undefined;

  afterEach(async () => {
    await client?.close();
    client = undefined;
    vi.restoreAllMocks();
  });

  it("la IA simulada se sustituye: no responde y deja constancia en el log", async () => {
    client = await openMigrated();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const c = await createLiveContainer({ pglite: client, secrets: new DevSecretsPort(), realMode: true });
    expect(c.llm).toBeInstanceOf(DisabledSimulatedLLM);
    expect(c.llm).not.toBeInstanceOf(SimulatedLLM);
    const result = await c.llm.generateStructured({
      role: "generator",
      schema: {} as never,
      messages: [],
    });
    expect(result).toMatchObject({ ok: false, error: { code: "AI_DISABLED_SIMULATED" } });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("ai.disabled_simulated"));
  });

  it("un proveedor de IA real pasado al contenedor se respeta en modo real", async () => {
    client = await openMigrated();
    const real = { generateStructured: vi.fn(async () => ({ ok: true as const, value: 1 })) };
    const c = await createLiveContainer({ pglite: client, secrets: new DevSecretsPort(), realMode: true, llm: real });
    expect(c.llm).toBe(real);
  });

  it("búsqueda de documentos y fuente de datos fallan con mensaje claro en modo real", async () => {
    client = await openMigrated();
    const c = await createLiveContainer({ pglite: client, secrets: new DevSecretsPort(), realMode: true });
    expect(c.documents).toBeInstanceOf(UnavailableDocumentSearch);
    expect(c.dataSource).toBeInstanceOf(UnavailableDataSource);
    await expect(c.documents.search("org", "mesa", 3)).rejects.toThrow(/no disponible en modo real/);
    const health = await c.dataSource.healthcheck({});
    expect(health).toMatchObject({ ok: false, error: { code: "SOURCE_UNAVAILABLE" } });
    const introspect = await c.dataSource.introspect({});
    expect(introspect).toMatchObject({ ok: false });
    await expect(async () => {
      for await (const _ of c.dataSource.pull({}, null)) void _;
    }).rejects.toThrow(/Fuente de datos no disponible en modo real/);
  });

  it("fuera de modo real los simuladores siguen disponibles", async () => {
    client = await openMigrated();
    const c = await createLiveContainer({ pglite: client, secrets: new DevSecretsPort() });
    expect(c.llm).toBeInstanceOf(SimulatedLLM);
    expect(c.documents).toBeInstanceOf(SimulatedDocumentSearch);
    expect(c.dataSource).toBeInstanceOf(SimulatedDataSource);
  });
});
