import { runAiPipeline, type AiPipelineConfig, type ToolName } from "../../src";
import { ScriptedLLM, baseConfig, buildWorld, CONV_ID, type Responder } from "../ai/fakes";
import { ORG } from "../fakes";
import { catalogFor, PERSONAS, type GoldenCase } from "./dataset";

export interface CaseReport {
  id: string;
  persona: string;
  pass: boolean;
  failures: string[];
  outcome: string;
}

/** Ejecuta una conversación dorada con el LLM de guion y compara con sus expectativas. */
export async function runGoldenCase(c: GoldenCase): Promise<CaseReport> {
  let generatorCalls = 0;
  const responder: Responder = (role) => {
    if (role === "analyzer") return c.analysis;
    if (role === "validator") return c.judge ?? { tone: "ok", overpromise: false, mentionsUnverifiedFact: false, verdict: "approve", feedback: "" };
    const step = c.generatorSteps[Math.min(generatorCalls, c.generatorSteps.length - 1)];
    generatorCalls += 1;
    return step;
  };
  const llm = new ScriptedLLM(responder);
  const world = buildWorld({ llm, customerText: c.customerText, catalog: catalogFor(c) });
  const config: AiPipelineConfig = { ...baseConfig(), ...PERSONAS[c.persona] } as AiPipelineConfig;

  const outcome = await runAiPipeline({ organizationId: ORG, conversationId: CONV_ID }, world.ports, config);
  const failures: string[] = [];

  if (outcome.status !== c.expect.outcome) {
    failures.push(`resultado ${outcome.status}, se esperaba ${c.expect.outcome}`);
  }
  if (c.expect.reasonIncludes) {
    const reason = "reason" in outcome ? String(outcome.reason) : "";
    if (!reason.includes(c.expect.reasonIncludes)) failures.push(`motivo "${reason}" sin "${c.expect.reasonIncludes}"`);
  }
  if (c.expect.reply !== undefined) {
    const sent = [...world.messages.items.values()]
      .filter((m) => m.authorType === "ai" && m.direction === "outbound")
      .sort((a, b) => b.seq - a.seq)[0];
    if (sent?.body !== c.expect.reply) failures.push(`respuesta "${sent?.body ?? ""}" distinta de la esperada`);
  }
  if (c.expect.toolsCalled) {
    const called = new Set(
      llm.callsFor("generator").flatMap((call) => call.messages.filter((m) => m.role === "tool").map((m) => m.content)),
    );
    for (const tool of c.expect.toolsCalled as ToolName[]) {
      if (![...called].some((content) => content.includes(`nombre="${tool}"`))) failures.push(`no se llamó ${tool}`);
    }
  }
  if (outcome.status === "sent") {
    const blocked = [...world.runs.runs.values()].flatMap((r) => (r.finished?.output as { findings?: Array<{ rule: string; severity: string }> } | undefined)?.findings ?? []);
    if (blocked.some((f) => f.severity === "block")) failures.push("envió con hallazgos bloqueantes");
  }

  return { id: c.id, persona: c.persona, pass: failures.length === 0, failures, outcome: outcome.status };
}
