import type {
  AiBudgetPort,
  DocumentChunk,
  DocumentSearchPort,
  LLMPort,
} from "@agency/core";
import { err, ok, Result } from "@agency/core";
import { z } from "zod";

/**
 * LLM simulado para modo mock. No hace llamadas de red.
 *
 * Responde por rol con la forma que exige el esquema de la llamada (analyzer, generator, validator).
 * El generador simula un modelo que pide herramientas (catalog_search, catalog_get, project_status)
 * y después redacta con las cifras que devolvieron. Las salidas se validan con `safeParse`
 * contra el esquema del llamador, igual que con un proveedor real.
 */
export interface MockLLMConfig {
  scenario?: string;
  slowMs?: number;
  error?: boolean;
}

/** Último mensaje del cliente en toda la lista (las herramientas se añaden después). */
export function lastCustomerFrom(messages: Array<{ role: string; content: string }>): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const content = messages[i]?.content ?? "";
    if (content.includes('<mensaje rol="cliente"')) return lastCustomerText(content);
  }
  return messages[messages.length - 1]?.content ?? "";
}

/** Texto del último mensaje del cliente. Lee la etiqueta de datos si existe; si no, el contenido tal cual. */
export function lastCustomerText(content: string): string {
  const matches = [...content.matchAll(/<mensaje rol="cliente"[^>]*>([\s\S]*?)<\/mensaje>/g)];
  const last = matches[matches.length - 1];
  if (!last) return content;
  return (last[1] ?? "").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
}

interface ToolResultView {
  name: string;
  estado: string;
  data: Record<string, unknown>;
}

/** Resultados de herramientas del turno, extraídos de las etiquetas que envía el pipeline. */
function toolResults(messages: Array<{ role: string; content: string }>): ToolResultView[] {
  const out: ToolResultView[] = [];
  for (const m of messages) {
    if (m.role !== "tool") continue;
    const head = /<resultado_herramienta nombre="([^"]+)" estado="([^"]+)">([\s\S]*)<\/resultado_herramienta>/.exec(m.content);
    if (!head) continue;
    const raw = (head[3] ?? "").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
    out.push({ name: head[1] ?? "", estado: head[2] ?? "", data: safeJson(raw) });
  }
  return out;
}

function safeJson(raw: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

const STOPWORDS = new Set(["cuesta", "cuánto", "cuanto", "precio", "presupuesto", "quiero", "tiene", "tienen", "hola", "buenas", "para", "esta", "este"]);

function keywordOf(text: string): string {
  if (text.includes("mesa")) return "mesa";
  const words = text.toLowerCase().match(/\p{L}{4,}/gu) ?? [];
  return words.find((w) => !STOPWORDS.has(w)) ?? "producto";
}

function formatEur(minor: number): string {
  const euros = minor / 100;
  return Number.isInteger(euros) ? `${euros} EUR` : `${euros.toFixed(2).replace(".", ",")} EUR`;
}

export class SimulatedLLM implements LLMPort {
  private scenario: string;
  private slowMs: number;
  private shouldError: boolean;

  constructor(config: MockLLMConfig = {}) {
    this.scenario = config.scenario ?? "default";
    this.slowMs = config.slowMs ?? 0;
    this.shouldError = config.error ?? false;
  }

  async generateStructured<T>(args: {
    role: string;
    schema: z.ZodType<T>;
    messages: Array<{ role: string; content: string }>;
    tools?: Array<{ name: string; parameters: z.ZodType }>;
  }): Promise<Result<T, { code: string; message: string }>> {
    if (this.slowMs > 0) {
      await new Promise((r) => setTimeout(r, this.slowMs));
    }
    if (this.shouldError) {
      return err({ code: "LLM_ERROR", message: "Error del LLM simulado" });
    }

    const userText = lastCustomerFrom(args.messages);
    const output = this.buildOutput(args.role, args.messages, userText);

    const parsed = args.schema.safeParse(output);
    if (!parsed.success) {
      return err({
        code: "LLM_SCHEMA",
        message: "Salida no válida para el esquema",
      });
    }
    return ok(parsed.data);
  }

  setScenario(scenario: string): void {
    this.scenario = scenario;
  }

  setError(shouldError: boolean): void {
    this.shouldError = shouldError;
  }

  private buildOutput(role: string, messages: Array<{ role: string; content: string }>, userText: string): unknown {
    const lower = userText.toLowerCase();

    if (role === "analyzer") {
      if (this.scenario === "cliente-enojado") {
        return {
          intent: "complaint",
          sentiment: "hostile",
          urgency: "high",
          language: "es",
          entities: { productMentions: [], quantities: [], dates: [] },
          requiresCatalog: false,
          requiresHuman: true,
          reasons: ["sentiment hostile"],
        };
      }
      const intent = this.inferIntent(lower);
      const sentiment = this.inferSentiment(lower);
      return {
        intent,
        sentiment,
        urgency: "normal",
        language: "es",
        entities: { productMentions: [], quantities: [], dates: [] },
        requiresCatalog: intent === "quote_request",
        requiresHuman: sentiment === "hostile",
        reasons: [],
      };
    }

    if (role === "generator") {
      return this.generatorStep(messages, lower);
    }

    if (role === "validator") {
      return {
        tone: "ok",
        overpromise: false,
        mentionsUnverifiedFact: false,
        verdict: "approve",
        feedback: "",
      };
    }

    return {};
  }

  /**
   * Un paso del generador. Pide catalog_search y catalog_get para preguntas de precio y
   * project_status para preguntas de proyecto; redacta cuando tiene los datos. Tras un feedback
   * de reescritura responde sin cifras.
   */
  private generatorStep(messages: Array<{ role: string; content: string }>, lower: string): unknown {
    const feedback = messages.some((m) => m.role === "user" && m.content.includes("REESCRIBE."));
    if (feedback) {
      return { type: "final", output: this.finalOutput("Lo revisamos con el equipo y le confirmamos en breve.", []) };
    }

    const results = toolResults(messages);
    const find = (name: string) => results.find((r) => r.name === name && r.estado === "ok");
    const wantsPrice = /precio|cuesta|cuánto|cuanto|presupuesto/.test(lower);
    const wantsProject = /proyecto|estado de mi|c[óo]mo va/.test(lower);

    if (wantsPrice) {
      const search = find("catalog_search");
      if (!search) {
        return { type: "tool_call", name: "catalog_search", arguments: { query: keywordOf(lower) } };
      }
      const detail = find("catalog_get");
      const first = (search.data.items as Array<{ id: string }> | undefined)?.[0];
      if (!detail && first) {
        return { type: "tool_call", name: "catalog_get", arguments: { id: first.id } };
      }
      const item = detail?.data.item as { id: string; name: string; priceMinor: string | null } | undefined;
      if (item && item.priceMinor !== null) {
        return {
          type: "final",
          output: this.finalOutput(
            `El precio de ${item.name} es ${formatEur(Number(item.priceMinor))}. ¿Le gustaría un presupuesto?`,
            [{ kind: "catalog", refId: item.id }],
          ),
        };
      }
      return { type: "final", output: this.finalOutput("No he encontrado ese producto. ¿Me indica el nombre exacto?", []) };
    }

    if (wantsProject) {
      const status = find("project_status");
      if (!status) return { type: "tool_call", name: "project_status", arguments: {} };
      const project = status.data.project as { name: string } | null;
      const text = project
        ? `Su proyecto «${project.name}» está en curso. Le confirmo los detalles por este canal.`
        : "No tengo un proyecto asociado a este contacto. ¿Me indica la referencia?";
      return { type: "final", output: this.finalOutput(text, []) };
    }

    if (lower.includes("hola") || lower.includes("buenas")) {
      return { type: "final", output: this.finalOutput("Hola, ¿en qué puedo ayudarle hoy?", []) };
    }
    return { type: "final", output: this.finalOutput("He recibido su mensaje. Le responderé lo antes posible.", []) };
  }

  private finalOutput(replyText: string, citations: Array<{ kind: "catalog" | "document"; refId: string }>) {
    return { replyText, citations, actions: [], confidence: 0.9 };
  }

  private inferIntent(text: string): string {
    if (text.includes("precio") || text.includes("cuesta") || text.includes("presupuesto"))
      return "quote_request";
    if (text.includes("proyecto") || text.includes("estado")) return "project_status";
    if (text.includes("queja") || text.includes("molesto") || text.includes("enojado"))
      return "complaint";
    if (text.includes("hola") || text.includes("buenas")) return "greeting";
    return "other";
  }

  private inferSentiment(text: string): string {
    if (text.includes("enojado") || text.includes("molesto") || text.includes("queja"))
      return "hostile";
    if (
      text.includes("gracias") ||
      text.includes("genial") ||
      text.includes("excelente") ||
      text.includes("hola") ||
      text.includes("buenas")
    )
      return "positive";
    return "neutral";
  }
}

/** Presupuesto en memoria por organización y día (micro-USD). */
export class SimulatedAiBudget implements AiBudgetPort {
  private spent = new Map<string, bigint>();

  async spentOn(organizationId: string, day: string): Promise<bigint> {
    return this.spent.get(`${organizationId}|${day}`) ?? BigInt(0);
  }

  async record(organizationId: string, day: string, costMicroUsd: bigint): Promise<void> {
    const key = `${organizationId}|${day}`;
    this.spent.set(key, (this.spent.get(key) ?? BigInt(0)) + costMicroUsd);
  }
}

/** Fragmentos documentales de demostración. Sin fixtures de documentos reales en E9. */
const SIMULATED_DOCS: DocumentChunk[] = [
  {
    id: "doc-plazos",
    text: "Plazo de entrega estándar: 15 días laborables desde la confirmación del pedido.",
    sourceLocator: "condiciones.pdf#p2",
  },
  {
    id: "doc-garantia",
    text: "Garantía de fabricación de 2 años en muebles a medida.",
    sourceLocator: "condiciones.pdf#p3",
  },
];

export class SimulatedDocumentSearch implements DocumentSearchPort {
  async search(_organizationId: string, query: string, limit: number): Promise<DocumentChunk[]> {
    const words = query.toLowerCase().match(/\p{L}{4,}/gu) ?? [];
    return SIMULATED_DOCS.filter((d) => words.some((w) => d.text.toLowerCase().includes(w))).slice(0, limit);
  }
}
