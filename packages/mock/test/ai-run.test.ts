import { describe, expect, it } from "vitest";
import { MockContainer } from "../src/container";
import { AI_RUN_EVENT, aiPipelineJob, attachAiRunHandler, type AiRunJobData } from "../src/ai";
import {
  buildSimulatedInbound,
  conversationKeyOf,
  processInboundJob,
  type InProcessJobPort,
} from "../src/jobs";
import { CONVERSATIONS, ORG_CARPINTERIA } from "../src/fixtures";
import { MOCK_BASE_TIME } from "../src/scenarios";
import type { SimulatedLLM } from "../src/llm";

/* E9 · cierre de ai-pipeline: el evento ai.run.requested ejecuta el pipeline real con LLM simulado. */

const ORG = ORG_CARPINTERIA.id;
const CONV = CONVERSATIONS[0]!;

async function setup(scenario: "ninguno" | "ventana-cerrada" | "llm-error") {
  const c = new MockContainer({ scenario });
  await c.seedFixtures();
  return c;
}

function aiData(eventKey: string): AiRunJobData {
  return { eventKey, organizationId: ORG, conversationId: CONV.id };
}

const outboxCount = (c: MockContainer) => c.outbox.items.size;

function lastAiMessage(c: MockContainer) {
  return [...c.messages.items.values()]
    .filter((m) => m.authorType === "ai" && m.direction === "outbound")
    .sort((a, b) => b.seq - a.seq)[0];
}

/** Mensaje entrante simulado del contacto de la conversación, ingerido como lo hace el webhook. */
async function ingestCustomerText(c: MockContainer, text: string, providerEventId: string): Promise<void> {
  const conv = await c.conversations.findById(CONV.id, ORG);
  const contact = await c.contacts.findById(conv!.contactId!, ORG);
  const event = buildSimulatedInbound(conv!, {
    providerEventId,
    text,
    occurredAt: c.clock.now(),
    displayName: contact?.displayName ?? null,
    externalContactId: contact!.phoneE164!,
  });
  const result = await processInboundJob(c, { conversationKey: conversationKeyOf(event), event });
  expect(result.isDuplicate).toBe(false);
}

describe("E9 · ai.run.requested en mock", () => {
  it("con la ventana abierta, un cliente que pregunta precio recibe un envío", async () => {
    const c = await setup("ninguno");
    c.clock.set(new Date(MOCK_BASE_TIME.getTime() + 60_000));
    await ingestCustomerText(c, "¿Cuánto cuesta el mueble 1?", "wamid.ai-envio-1");
    attachAiRunHandler(c.jobs as InProcessJobPort, c);

    await c.jobs.emit({ id: "evt-ai-envio-1", name: AI_RUN_EVENT, data: aiData("evt-ai-envio-1") });

    expect(outboxCount(c)).toBe(1);
    expect(lastAiMessage(c)?.body).toMatch(/^El precio de Muebles 1 es 5,37 EUR/);
  });

  it("con la ventana de 24 h cerrada, el mismo evento produce un borrador y no un envío", async () => {
    const c = await setup("ventana-cerrada");

    const outcome = await aiPipelineJob(c, aiData("evt-ai-borrador-1"));

    expect(outcome).toMatchObject({ status: "draft" });
    expect(outboxCount(c)).toBe(0);
  });

  it("el mismo id de evento no ejecuta dos veces: no hay segundo envío", async () => {
    const c = await setup("ninguno");
    c.clock.set(new Date(MOCK_BASE_TIME.getTime() + 60_000));
    await ingestCustomerText(c, "¿Cuánto cuesta el mueble 1?", "wamid.ai-dup-1");
    attachAiRunHandler(c.jobs as InProcessJobPort, c);
    const event = { id: "evt-ai-dup-1", name: AI_RUN_EVENT, data: aiData("evt-ai-dup-1") };

    await c.jobs.emit(event);
    await c.jobs.emit(event);
    const again = await aiPipelineJob(c, aiData("evt-ai-dup-1"));

    expect(outboxCount(c)).toBe(1);
    expect(again).toEqual({ status: "duplicate", eventKey: "evt-ai-dup-1" });
  });

  it("un error reintentable libera la clave: el reintento del mismo evento sí ejecuta", async () => {
    const c = await setup("llm-error");
    const first = await aiPipelineJob(c, aiData("evt-ai-reintento-1"));
    expect(first).toMatchObject({ status: "error", retryable: true });

    (c.llm as SimulatedLLM).setError(false);
    const retry = await aiPipelineJob(c, aiData("evt-ai-reintento-1"));

    expect(retry.status).not.toBe("duplicate");
    expect(retry.status).not.toBe("error");
  });

  it("sin clave de evento el caso de uso rechaza la ejecución", async () => {
    const c = await setup("ninguno");
    await expect(aiPipelineJob(c, aiData(""))).rejects.toThrow(/clave de evento/);
  });
});
