import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AnalyzerOutput,
  GeneratorOutput,
  type OutboundMessageV1,
  type SourceRecord,
} from "@agency/contracts";
import { MockContainer } from "../src/container";
import {
  CONVERSATIONS,
  ORG_CARPINTERIA,
} from "../src/fixtures";
import {
  LLM_SLOW_SCENARIO_MS,
  MOCK_SCENARIOS,
  isStaleSource,
  parseMockScenario,
} from "../src/scenarios";

const CONV_ID = "00000000-0000-4000-8000-000000000001";
const CTX = { organizationId: ORG_CARPINTERIA.id, conversationId: CONV_ID, actor: "human" as const };

function textMessage(conversationId: string, clientRef: string): OutboundMessageV1 {
  return {
    schemaVersion: 1,
    conversationId,
    clientRef,
    content: { type: "text", text: "Hola" },
  } as OutboundMessageV1;
}

const analyzerInput = (text: string) => ({
  role: "analyzer",
  schema: AnalyzerOutput,
  messages: [{ role: "user", content: text }],
});

afterEach(() => {
  vi.useRealTimers();
});

describe("escenarios: activación", () => {
  it("parseMockScenario acepta los diez nombres; ausencia o vacío equivalen a ninguno", () => {
    expect(MOCK_SCENARIOS).toHaveLength(10);
    for (const name of MOCK_SCENARIOS) {
      expect(parseMockScenario(name)).toBe(name);
    }
    expect(parseMockScenario(undefined)).toBe("ninguno");
    expect(parseMockScenario(null)).toBe("ninguno");
    expect(parseMockScenario("")).toBe("ninguno");
    expect(parseMockScenario("  ")).toBe("ninguno");
  });

  it("un escenario desconocido falla con mensaje que lista los válidos", () => {
    expect(() => parseMockScenario("ventana-cerrad")).toThrow(/escenario desconocido "ventana-cerrad"/);
    expect(() => parseMockScenario("ventana-cerrad")).toThrow(/llm-error/);
  });

  it("el contenedor usa ninguno por defecto y no lee MOCK_SCENARIO del entorno", () => {
    const previous = process.env.MOCK_SCENARIO;
    process.env.MOCK_SCENARIO = "llm-error";
    try {
      expect(new MockContainer().scenario).toBe("ninguno");
      expect(new MockContainer({ scenario: "llm-error" }).scenario).toBe("llm-error");
    } finally {
      if (previous === undefined) delete process.env.MOCK_SCENARIO;
      else process.env.MOCK_SCENARIO = previous;
    }
  });
});

describe("escenario inbox-vacia", () => {
  it("no siembra conversaciones; el camino feliz sí", async () => {
    const vacia = new MockContainer({ scenario: "inbox-vacia" });
    await vacia.seedFixtures();
    expect(await vacia.conversations.listByOrganization(ORG_CARPINTERIA.id)).toHaveLength(0);

    const feliz = new MockContainer({});
    await feliz.seedFixtures();
    expect(await feliz.conversations.listByOrganization(ORG_CARPINTERIA.id)).toHaveLength(CONVERSATIONS.length);
  });
});

describe("escenario cliente-enojado", () => {
  it("el analizador devuelve hostilidad y exige humano, validado con AnalyzerOutput", async () => {
    const container = new MockContainer({ scenario: "cliente-enojado" });
    const res = await container.llm.generateStructured(analyzerInput("Hola, quiero el estado"));
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(AnalyzerOutput.safeParse(res.value).success).toBe(true);
      expect(res.value.sentiment).toBe("hostile");
      expect(res.value.requiresHuman).toBe(true);
    }
  });
});

describe("escenario envio-fallido", () => {
  it("el canal falla primero con error transitorio, luego permanente, y después envía", async () => {
    const container = new MockContainer({ scenario: "envio-fallido" });
    const first = await container.channel.send(textMessage(CONV_ID, "10000000-0000-4000-8000-000000000001"), CTX);
    const second = await container.channel.send(textMessage(CONV_ID, "10000000-0000-4000-8000-000000000002"), CTX);
    const third = await container.channel.send(textMessage(CONV_ID, "10000000-0000-4000-8000-000000000003"), CTX);

    expect(first.ok).toBe(false);
    if (!first.ok) expect(first.error).toMatchObject({ code: "TRANSIENT", retryable: true });
    expect(second.ok).toBe(false);
    if (!second.ok) expect(second.error).toMatchObject({ code: "PERMANENT", retryable: false });
    expect(third.ok).toBe(true);
  });
});

describe("escenario envio-desconocido", () => {
  it("el envío devuelve resultado unknown sin id de proveedor; la reconciliación por clientRef lo ve", async () => {
    const container = new MockContainer({ scenario: "envio-desconocido" });
    const clientRef = "20000000-0000-4000-8000-000000000001";
    const res = await container.channel.send(textMessage(CONV_ID, clientRef), CTX);
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.value.providerMessageId).toBeNull();
    expect(container.channel.statusOf(clientRef)).toBe("unknown");
  });
});

describe("escenario ventana-cerrada", () => {
  it("rechaza texto fuera de la ventana de 24 h medida con el Clock y admite envío tras un inbound nuevo", async () => {
    const container = new MockContainer({ scenario: "ventana-cerrada" });
    await container.seedFixtures();
    const conv = CONVERSATIONS[0]!;

    // El reloj está 25 h después del instante base; el último inbound de la conversación es de hace 2 h.
    const closed = await container.channel.send(
      textMessage(conv.id, "30000000-0000-4000-8000-000000000001"),
      { ...CTX, conversationId: conv.id },
    );
    expect(closed.ok).toBe(false);
    if (!closed.ok) expect(closed.error).toMatchObject({ code: "WINDOW_CLOSED", retryable: false });

    container.channel.recordInbound(conv.id, container.clock.now());
    const reopened = await container.channel.send(
      textMessage(conv.id, "30000000-0000-4000-8000-000000000002"),
      { ...CTX, conversationId: conv.id },
    );
    expect(reopened.ok).toBe(true);
  });
});

describe("escenario conflicto-automode", () => {
  it("detecta una ejecución de IA cuya versión esperada ya no coincide con la conversación", async () => {
    const container = new MockContainer({ scenario: "conflicto-automode" });
    await container.seedFixtures();
    const conflicts = await container.findAutomodeConflicts();
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]).toMatchObject({
      conversationId: CONVERSATIONS[0]!.id,
      expectedVersion: 2,
      currentVersion: 3,
    });
    const conv = await container.conversations.findById(CONVERSATIONS[0]!.id, ORG_CARPINTERIA.id);
    expect(conv?.automode).toBe("AI_ON");
    expect(conv?.automodeReason).toMatch(/Conflicto/);
  });

  it("el camino feliz no tiene conflictos", async () => {
    const container = new MockContainer({});
    await container.seedFixtures();
    expect(await container.findAutomodeConflicts()).toHaveLength(0);
  });
});

describe("escenario datos-desactualizados", () => {
  it("el conector devuelve registros con sourceUpdatedAt de hace 90 días", async () => {
    const container = new MockContainer({ scenario: "datos-desactualizados" });
    const records: SourceRecord[] = [];
    for await (const r of container.dataSource.pull({}, null)) records.push(r as SourceRecord);

    expect(records.length).toBeGreaterThan(0);
    const now = container.clock.now();
    for (const r of records) {
      expect(isStaleSource(r.sourceUpdatedAt, now, 30)).toBe(true);
    }
  });

  it("en el camino feliz los registros no están desactualizados", async () => {
    const container = new MockContainer({});
    const records: SourceRecord[] = [];
    for await (const r of container.dataSource.pull({}, null)) records.push(r as SourceRecord);
    expect(records.every((r) => !isStaleSource(r.sourceUpdatedAt, container.clock.now(), 30))).toBe(true);
  });
});

describe("escenario llm-lento", () => {
  it("la respuesta no llega antes del retardo configurado y sigue siendo válida", async () => {
    vi.useFakeTimers();
    const container = new MockContainer({ scenario: "llm-lento" });
    let settled = false;
    const pending = container.llm.generateStructured(analyzerInput("Hola")).then((r) => {
      settled = true;
      return r;
    });

    await vi.advanceTimersByTimeAsync(LLM_SLOW_SCENARIO_MS - 1);
    expect(settled).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    const res = await pending;
    expect(settled).toBe(true);
    expect(res.ok).toBe(true);
    if (res.ok) expect(AnalyzerOutput.safeParse(res.value).success).toBe(true);
  });
});

describe("escenario llm-error", () => {
  it("el LLM devuelve LLM_ERROR para cualquier rol", async () => {
    const container = new MockContainer({ scenario: "llm-error" });
    const analyzer = await container.llm.generateStructured(analyzerInput("Hola"));
    const generator = await container.llm.generateStructured({
      role: "generator",
      schema: GeneratorOutput,
      messages: [{ role: "user", content: "¿Cuánto cuesta?" }],
    });
    for (const res of [analyzer, generator]) {
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.error.code).toBe("LLM_ERROR");
    }
  });
});
