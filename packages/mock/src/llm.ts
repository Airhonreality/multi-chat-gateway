import type { LLMPort } from "@agency/core";
import { err, ok, Result } from "@agency/core";
import { z } from "zod";

/**
 * LLM simulado para modo mock.
 * Respuestas guionadas por escenario, validadas con los mismos esquemas Zod.
 * Permite probar caminos de aprobación, escalado y bloqueo.
 */
export interface MockLLMConfig {
  scenario?: string;
  slowMs?: number;
  error?: boolean;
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
    tools?: Array<{ name: string; parameters: z.ZodType<unknown> }>;
  }): Promise<Result<T, { code: string; message: string }>> {
    if (this.slowMs > 0) {
      await new Promise((r) => setTimeout(r, this.slowMs));
    }
    if (this.shouldError) {
      return err({ code: "LLM_ERROR", message: "Error del LLM simulado" });
    }

    const lastUser = args.messages[args.messages.length - 1]?.content ?? "";
    const output = this.buildOutput(args.role, lastUser, this.scenario);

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

  private buildOutput(role: string, userText: string, scenario: string): unknown {
    const lower = userText.toLowerCase();

    if (scenario === "cliente-enojado" && role === "analyzer") {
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

    if (role === "analyzer") {
      return {
        intent: this.inferIntent(lower),
        sentiment: this.inferSentiment(lower),
        urgency: "normal",
        language: "es",
        entities: {
          productMentions: [],
          quantities: [],
          dates: [],
        },
        requiresCatalog: this.inferIntent(lower) === "quote_request",
        requiresHuman: this.inferSentiment(lower) === "hostile",
        reasons: [],
      };
    }

    if (role === "generator") {
      return {
        replyText: this.generateReply(lower),
        citations: [],
        actions: [],
        confidence: 0.9,
      };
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

  private generateReply(text: string): string {
    const lower = text.toLowerCase();
    if (lower.includes("precio") || lower.includes("cuesta")) {
      return "El precio de la mesa es 200 EUR. ¿Le gustaría un presupuesto?";
    }
    if (lower.includes("hola") || lower.includes("buenas")) {
      return "Hola, ¿en qué puedo ayudarle hoy?";
    }
    return "He recibido su mensaje. Le responderé lo antes posible.";
  }
}
