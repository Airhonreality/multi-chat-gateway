import { afterEach, describe, expect, it, vi } from "vitest";
import { relayOutbox, runAiPipeline, utcDay, type AiPipelinePorts, type AiPipelineConfig, DEFAULT_PIPELINE_TIMEOUTS } from "@agency/core";
import { MockContainer } from "../src/container";
import { SimulatedAiBudget, SimulatedDocumentSearch } from "../src/llm";
import { CATALOG, CONVERSATIONS, ORG_CARPINTERIA } from "../src/fixtures";
import type { MockScenario } from "../src/scenarios";
import { MOCK_BASE_TIME } from "../src/scenarios";

/* Escenarios del mock de IA (doc 07, E9): el pipeline completo con LLM simulado y repositorios del contenedor. */

const ORG = ORG_CARPINTERIA.id;
const CONV = CONVERSATIONS[0]!;
const PERSONA = { defaultMode: "auto_send" as const, actionModes: {}, prohibitedTerms: ["garantía total"] };

async function setup(scenario: MockScenario) {
  const c = new MockContainer({ scenario });
  await c.seedFixtures();
  const budget = new SimulatedAiBudget();
  const ports: AiPipelinePorts = {
    conversations: c.conversations,
    messages: c.messages,
    contacts: c.contacts,
    projects: c.projects,
    catalog: c.catalog,
    outbox: c.outbox,
    aiRuns: c.aiRuns,
    aiDrafts: c.aiDrafts,
    documents: new SimulatedDocumentSearch(),
    budget,
    llm: c.llm,
    uow: c.uow,
    clock: c.clock,
    ids: c.ids,
  };
  return { c, ports, budget };
}

const config = (over: Partial<AiPipelineConfig> = {}): AiPipelineConfig => ({
  persona: PERSONA,
  language: "es",
  channelMaxTextLength: 1000,
  maxContextTokens: 1500,
  maxContextMessages: 30,
  dailyLimitMicroUsd: 1_000_000_000n,
  pricing: {
    analyzer: { inputPerMTokMicroUsd: 1_000_000, outputPerMTokMicroUsd: 4_000_000 },
    generator: { inputPerMTokMicroUsd: 3_000_000, outputPerMTokMicroUsd: 15_000_000 },
    validator: { inputPerMTokMicroUsd: 1_000_000, outputPerMTokMicroUsd: 4_000_000 },
  },
  timeoutMs: DEFAULT_PIPELINE_TIMEOUTS.timeoutMs,
  totalTimeoutMs: DEFAULT_PIPELINE_TIMEOUTS.totalTimeoutMs,
  maxRewrites: 1,
  staleAfterDays: 30,
  ...over,
});

/** Mensaje entrante nuevo del cliente, como lo deja `ingestInbound`. */
async function customerMessage(c: MockContainer, conversationId: string, text: string, at: Date): Promise<void> {
  const reserved = await c.conversations.incrementSeqAndVersion(conversationId, ORG, null);
  if (!reserved) throw new Error("no se pudo reservar seq");
  await c.messages.save({
    id: crypto.randomUUID(),
    organizationId: ORG,
    conversationId,
    seq: reserved.lastSeq,
    direction: "inbound",
    authorType: "contact",
    authorMembershipId: null,
    aiRunId: null,
    contentType: "text",
    body: text,
    content: { type: "text", text },
    status: "received",
    providerMessageId: null,
    clientRef: crypto.randomUUID(),
    error: null,
    sentAt: null,
    deliveredAt: null,
    readAt: null,
    createdAt: at,
  });
  // Lo mismo que hace ingestInbound al cerrar la reserva: suma la no leída y fija las horas de entrada (D97).
  await c.conversations.registrarEntrante(conversationId, ORG, { occurredAt: at, now: at });
}

/** Sustituye los precios del catálogo por los de la fuente simulada (con su antigüedad). */
async function syncCatalogFromSource(c: MockContainer): Promise<void> {
  const idByExternal = new Map(CATALOG.map((i) => [i.externalId, i]));
  for await (const record of c.dataSource.pull({}, null)) {
    const item = idByExternal.get((record as { externalId: string }).externalId);
    if (!item) continue;
    await c.catalog.upsert({ ...item, sourceUpdatedAt: new Date((record as { sourceUpdatedAt: string }).sourceUpdatedAt) });
  }
}

const outboxCount = (c: MockContainer) => c.outbox.items.size;

/** Último mensaje saliente de la IA (los fixtures también tienen respuestas de IA). */
function lastAiMessage(c: MockContainer) {
  return [...c.messages.items.values()]
    .filter((m) => m.authorType === "ai" && m.direction === "outbound")
    .sort((a, b) => b.seq - a.seq)[0];
}

afterEach(() => {
  vi.useRealTimers();
});

describe("escenarios de IA en el mock", () => {
  it("ninguno: precio de un producto con herramientas se envía", async () => {
    const { c, ports } = await setup("ninguno");
    await customerMessage(c, CONV.id, "¿Cuánto cuesta el mueble 1?", new Date(MOCK_BASE_TIME.getTime() - 60_000));

    const outcome = await runAiPipeline({ organizationId: ORG, conversationId: CONV.id }, ports, config());

    expect(outcome.status).toBe("sent");
    expect(outboxCount(c)).toBe(1);
    const sent = lastAiMessage(c);
    expect(sent?.body).toMatch(/^El precio de Muebles 1 es 5,37 EUR/);
  });

  it("cliente-enojado: escala a humano y no envía nada", async () => {
    const { c, ports } = await setup("cliente-enojado");
    const outcome = await runAiPipeline({ organizationId: ORG, conversationId: CONV.id }, ports, config());

    expect(outcome).toMatchObject({ status: "escalated", reason: "analyzer_requires_human" });
    expect(outboxCount(c)).toBe(0);
    expect((await c.conversations.findById(CONV.id, ORG))?.automode).toBe("HUMAN");
  });

  it("llm-error: estado de error reintentable, sin envío y la conversación sigue en IA", async () => {
    const { c, ports } = await setup("llm-error");
    const outcome = await runAiPipeline({ organizationId: ORG, conversationId: CONV.id }, ports, config());

    expect(outcome).toMatchObject({ status: "error", stage: "analyzer", code: "LLM_ERROR", retryable: true });
    expect(outboxCount(c)).toBe(0);
    expect(await c.aiDrafts.findById("none", ORG)).toBeNull();
    expect((await c.conversations.findById(CONV.id, ORG))?.automode).toBe("AI_ON");
  });

  it("llm-lento: responde dentro del plazo por etapa y envía", async () => {
    vi.useFakeTimers();
    const { c, ports } = await setup("llm-lento");
    await customerMessage(c, CONV.id, "¿Cuánto cuesta el mueble 1?", new Date(MOCK_BASE_TIME.getTime() - 60_000));

    const started = Date.now();
    const run = runAiPipeline({ organizationId: ORG, conversationId: CONV.id }, ports, config());
    for (let i = 0; i < 30; i++) await vi.advanceTimersByTimeAsync(500);
    const outcome = await run;

    expect(outcome.status).toBe("sent");
    expect(Date.now() - started).toBeLessThan(DEFAULT_PIPELINE_TIMEOUTS.totalTimeoutMs);
  });

  it("llm-lento con plazo menor que el retardo: se corta y no envía", async () => {
    vi.useFakeTimers();
    const { c, ports } = await setup("llm-lento");
    const run = runAiPipeline({ organizationId: ORG, conversationId: CONV.id }, ports, config({ timeoutMs: 1_000 }));
    await vi.advanceTimersByTimeAsync(1_000);
    const outcome = await run;

    expect(outcome).toMatchObject({ status: "timeout", stage: "analyzer" });
    expect(outboxCount(c)).toBe(0);
  });

  it("conflicto-automode: la ejecución arrancó en la versión 2 y el hilo está en 3; se cancela y queda borrador", async () => {
    const { c, ports } = await setup("conflicto-automode");
    expect((await c.conversations.findById(CONV.id, ORG))?.version).toBe(3);

    const outcome = await runAiPipeline({ organizationId: ORG, conversationId: CONV.id, expectedVersion: 2 }, ports, config());

    expect(outcome).toMatchObject({ status: "draft", reason: "version_conflict" });
    expect(outboxCount(c)).toBe(0);
  });

  it("ventana-cerrada: texto libre fuera de 24 h queda como borrador", async () => {
    const { c, ports } = await setup("ventana-cerrada");
    const outcome = await runAiPipeline({ organizationId: ORG, conversationId: CONV.id }, ports, config());
    expect(outcome).toMatchObject({ status: "draft", reason: "window_closed" });
    expect(outboxCount(c)).toBe(0);
  });

  it("datos-desactualizados: la cifra de una fuente de 90 días se bloquea y la respuesta se envía sin ella", async () => {
    const { c, ports } = await setup("datos-desactualizados");
    await syncCatalogFromSource(c);
    await customerMessage(c, CONV.id, "¿Cuánto cuesta el mueble 1?", new Date(MOCK_BASE_TIME.getTime() - 60_000));

    const outcome = await runAiPipeline({ organizationId: ORG, conversationId: CONV.id }, ports, config());

    expect(outcome.status).toBe("sent");
    const sent = lastAiMessage(c);
    expect(sent?.body).not.toMatch(/EUR/);
  });

  it("inbox-vacía: no hay conversación que procesar", async () => {
    const { ports } = await setup("inbox-vacia");
    const outcome = await runAiPipeline({ organizationId: ORG, conversationId: CONV.id }, ports, config());
    expect(outcome).toEqual({ status: "skipped", runId: null, reason: "NOT_FOUND" });
  });

  it("presupuesto agotado en el escenario feliz: borrador, nunca envío", async () => {
    const { c, ports, budget } = await setup("ninguno");
    await budget.record(ORG, utcDay(MOCK_BASE_TIME), 10n);
    const outcome = await runAiPipeline({ organizationId: ORG, conversationId: CONV.id }, ports, config({ dailyLimitMicroUsd: 10n }));
    expect(outcome).toMatchObject({ status: "draft", reason: "budget_exhausted" });
    expect(outboxCount(c)).toBe(0);
  });
});

describe("escenarios de envío tras una respuesta de IA", () => {
  it("envio-fallido: el relay deja el mensaje en failed (no se reintenta solo)", async () => {
    const { c, ports } = await setup("envio-fallido");
    await customerMessage(c, CONV.id, "¿Cuánto cuesta el mueble 1?", new Date(MOCK_BASE_TIME.getTime() - 60_000));
    const outcome = await runAiPipeline({ organizationId: ORG, conversationId: CONV.id }, ports, config());
    expect(outcome.status).toBe("sent");

    const relay = await relayOutbox({ workerId: "w1", limit: 10 }, { ...ports, channel: c.channel, ids: c.ids, clock: c.clock, outbox: c.outbox, messages: c.messages, conversations: c.conversations });
    expect(relay).toMatchObject({ ok: true, value: { failed: 1 } });
    const sent = lastAiMessage(c);
    expect(sent?.status).toBe("failed");
  });

  it("envio-desconocido: el relay deja el mensaje en unknown sin reintento automático", async () => {
    const { c, ports } = await setup("envio-desconocido");
    await customerMessage(c, CONV.id, "¿Cuánto cuesta el mueble 1?", new Date(MOCK_BASE_TIME.getTime() - 60_000));
    await runAiPipeline({ organizationId: ORG, conversationId: CONV.id }, ports, config());
    const relay = await relayOutbox({ workerId: "w1", limit: 10 }, { ...ports, channel: c.channel, ids: c.ids, clock: c.clock, outbox: c.outbox, messages: c.messages, conversations: c.conversations });
    expect(relay).toMatchObject({ ok: true, value: { unknown: 1 } });
    const sent = lastAiMessage(c);
    expect(sent?.status).toBe("unknown");
  });
});
