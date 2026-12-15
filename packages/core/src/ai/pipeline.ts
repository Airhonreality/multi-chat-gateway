import { JudgeOutput, type AiRole, type AnalyzerOutput, type GeneratorOutput } from "@agency/contracts";
import type {
  AiDraftReads,
  AiDraftRepository,
  AiRunRepository,
  ConversationRepository,
  ContactRepository,
  MessageRepository,
  OutboxRepository,
  ProjectRepository,
  CatalogRepository,
  UowPorts,
} from "../application";
import type { Clock, IdGenerator, LLMPort } from "../ports";
import { budgetState, utcDay, type PricingByRole } from "./budget";
import type { AiBudgetPort, DocumentSearchPort, TimerPort } from "./ports";
import { loadContext } from "./context";
import type { AiContext } from "./context";
import { runAnalyzer } from "./analyzer";
import { runGenerator, MAX_TOOL_STEPS } from "./generator";
import { detectInternalDataRequest, detectPromptInjection } from "./guards";
import { callModel, type ModelCallDeps, type ModelFailure } from "./model";
import { decide, type PersonaPolicy } from "./policy";
import { dispatchDecision, type DispatchResult } from "./dispatch";
import { JUDGE_SYSTEM, conversationBlock, wrapData } from "./prompt";
import { feedbackFor, hasBlock, validateDeterministic } from "./validator";
import type { Finding } from "./grounding";
import type { Figure } from "./grounding";
import type { ToolCallRecord, ToolContext } from "./tools";
import { systemTimers, withTimeout } from "./timeout";
import {
  contextoDeFlujo,
  decisionDeFlujo,
  ejecutarTurnoFlujo,
  type FlujosPort,
  type HerramientaOmitida,
  type ResultadoTurnoFlujo,
  type SeleccionFlujo,
} from "../flows/turno";

export interface AiPipelineConfig {
  persona: PersonaPolicy;
  /** Idioma esperado de las respuestas (LANGUAGE_MISMATCH). */
  language: string;
  channelMaxTextLength: number;
  maxContextTokens: number;
  maxContextMessages: number;
  /** Límite diario de coste por organización, en micro-USD. Al alcanzarlo, draft_only. */
  dailyLimitMicroUsd: bigint;
  pricing: PricingByRole;
  /** Tiempo máximo por llamada al modelo. */
  timeoutMs: number;
  /** Tiempo máximo de toda la ejecución. */
  totalTimeoutMs: number;
  /** Reescrituras permitidas tras un bloqueo del validador. */
  maxRewrites: number;
  staleAfterDays: number;
  maxToolSteps?: number;
}

export const DEFAULT_PIPELINE_TIMEOUTS = { timeoutMs: 5_000, totalTimeoutMs: 20_000 } as const;

export interface AiPipelinePorts extends UowPorts {
  conversations: ConversationRepository;
  messages: MessageRepository;
  contacts: ContactRepository;
  projects: ProjectRepository;
  catalog: CatalogRepository;
  outbox: OutboxRepository;
  aiRuns: AiRunRepository;
  aiDrafts: AiDraftRepository & AiDraftReads;
  documents: DocumentSearchPort;
  budget: AiBudgetPort;
  /** Modelo principal con los roles analyzer y generator. */
  llm: LLMPort;
  /** Juez opcional (rol validator). Si falta, solo rige la capa determinista. */
  judge?: LLMPort | undefined;
  clock: Clock;
  ids: IdGenerator;
  timers?: TimerPort;
  /**
   * Selección del flujo activo de la organización. Si falta, o no hay flujo activo, el turno usa el
   * pipeline E9 sin cambios. Un flujo que no se puede ejecutar también cae en E9 (con motivo).
   */
  flujos?: FlujosPort | undefined;
}

export type PipelineOutcome =
  | { status: "sent"; runId: string; messageId: string }
  | { status: "draft"; runId: string; draftId: string; reason: string }
  | { status: "escalated"; runId: string; draftId: string | null; reason: string }
  | { status: "skipped"; runId: null; reason: string }
  | { status: "error"; runId: string; stage: AiRole | "dispatch" | "context"; code: string; retryable: true }
  | { status: "timeout"; runId: string; stage: AiRole | "dispatch" | "context" };

interface RunState {
  stage: AiRole | "dispatch" | "context";
  costMicroUsd: bigint;
  findings: Finding[];
  toolCalls: ToolCallRecord[];
  rewrites: number;
  aborted: boolean;
  /** Motor que respondió: el flujo publicado o el pipeline E9. */
  motor: "e9" | "flujo";
  /** Motivo por el que un flujo activo no respondió y se usó E9. Null si no hubo flujo o fue el motor. */
  motivoFallback: string | null;
  flujo: { slug: string; version: number; flowVersionId: string; agentes: Array<{ slug: string; version: number }> } | null;
  recorrido: string[];
  herramientasOmitidas: HerramientaOmitida[];
}

/**
 * Ejecuta el pipeline completo para una conversación en AI_ON:
 * context → analyzer → generator (con herramientas) → validator (determinista y juez) →
 * policy → dispatch. Cada llamada al modelo tiene tiempo máximo; la ejecución completa también.
 * Un resultado tardío no se usa: si vence el plazo, no se despacha nada.
 */
export async function runAiPipeline(
  input: { organizationId: string; conversationId: string; expectedVersion?: number | null },
  ports: AiPipelinePorts,
  config: AiPipelineConfig,
): Promise<PipelineOutcome> {
  const timers = ports.timers ?? systemTimers;
  const loaded = await loadContext(input, {
    conversations: ports.conversations,
    messages: ports.messages,
    contacts: ports.contacts,
    projects: ports.projects,
    budget: ports.budget,
    clock: ports.clock,
    dailyLimitMicroUsd: config.dailyLimitMicroUsd,
    maxContextTokens: config.maxContextTokens,
    maxContextMessages: config.maxContextMessages,
  });
  if (loaded.kind === "skip") return { status: "skipped", runId: null, reason: loaded.reason };
  const ctx = loaded.ctx;

  const seleccion = await seleccionarMotor(ports.flujos, ctx.organizationId);
  const startedAt = ports.clock.now();
  const runId = await ports.aiRuns.create({
    organizationId: ctx.organizationId,
    conversationId: ctx.conversationId,
    triggeringMessageId: null,
    stage: "context",
    promptVersionId: null,
    modelProfileId: null,
    inputHash: null,
    input: { expectedVersion: ctx.expectedVersion, budget: ctx.budget },
    output: null,
    status: "running",
    inputTokens: null,
    outputTokens: null,
    costMicroUsd: null,
    latencyMs: null,
    error: null,
    finishedAt: null,
  });

  const state: RunState = {
    stage: "context",
    costMicroUsd: BigInt(0),
    findings: [],
    toolCalls: [],
    rewrites: 0,
    aborted: false,
    motor: "e9",
    motivoFallback: seleccion.kind === "fallback" ? seleccion.motivo : null,
    flujo: null,
    recorrido: [],
    herramientasOmitidas: seleccion.kind === "fallback" || seleccion.kind === "flujo" ? seleccion.herramientasOmitidas : [],
  };

  // Un flujo puede tardar más que el presupuesto E9: el total se ajusta al presupuesto del flujo.
  const totalMs = seleccion.kind === "flujo" ? Math.max(config.totalTimeoutMs, seleccion.flow.presupuestoMs + 1_000) : config.totalTimeoutMs;
  const work = executeStages(ctx, runId, ports, config, state, timers, seleccion);
  const timed = await withTimeout(work, totalMs, timers);
  if (seleccion.kind === "flujo") await seleccion.liberar().catch(() => undefined);
  let outcome: PipelineOutcome;
  if (timed.ok) {
    outcome = timed.value;
  } else {
    state.aborted = true;
    outcome = { status: "timeout", runId, stage: state.stage };
  }

  await ports.aiRuns.finish(runId, {
    status: outcome.status === "error" ? "error" : outcome.status === "timeout" ? "timeout" : "ok",
    output: {
      outcome: outcome.status,
      stage: state.stage,
      findings: state.findings.map((f) => ({ rule: f.ruleCode, severity: f.severity })),
      tools: state.toolCalls.map((t) => ({ name: t.name, latencyMs: t.latencyMs })),
      rewrites: state.rewrites,
      motor: state.motor,
      flujo: state.flujo,
      motivoFallback: state.motivoFallback,
      recorrido: state.recorrido,
      herramientasOmitidas: state.herramientasOmitidas,
    },
    error: outcome.status === "error" ? { code: outcome.code } : null,
    finishedAt: ports.clock.now(),
    latencyMs: ports.clock.now().getTime() - startedAt.getTime(),
    costMicroUsd: state.costMicroUsd,
  });
  return outcome;
}

/**
 * Resuelve qué motor responde. Cualquier fallo al leer la configuración del flujo activo se convierte
 * en un motivo de fallback: nunca impide responder (E14, sección 3).
 */
async function seleccionarMotor(flujos: FlujosPort | undefined, organizationId: string): Promise<SeleccionFlujo> {
  if (!flujos) return { kind: "sin_flujo" };
  try {
    return await flujos.seleccionar(organizationId);
  } catch {
    return { kind: "fallback", motivo: "No se pudo leer la configuración del flujo activo", herramientasOmitidas: [] };
  }
}

async function executeStages(
  ctx: AiContext,
  runId: string,
  ports: AiPipelinePorts,
  config: AiPipelineConfig,
  state: RunState,
  timers: TimerPort,
  seleccion: SeleccionFlujo,
): Promise<PipelineOutcome> {
  const day = () => utcDay(ports.clock.now());
  const modelDeps = (llm: LLMPort): ModelCallDeps => ({
    llm,
    timers,
    timeoutMs: config.timeoutMs,
    pricing: config.pricing,
    recordCost: async (cost) => {
      state.costMicroUsd += cost;
      await ports.budget.record(ctx.organizationId, day(), cost);
    },
  });
  const fail = (stage: "analyzer" | "generator" | "validator", error: ModelFailure): PipelineOutcome =>
    error.timeout
      ? { status: "timeout", runId, stage }
      : { status: "error", runId, stage, code: error.code, retryable: true };
  const dispatch = async (
    decision: ReturnType<typeof decide>,
    body: string | null,
    actions: GeneratorOutput["actions"],
  ): Promise<PipelineOutcome> => {
    state.stage = "dispatch";
    if (state.aborted) return { status: "timeout", runId, stage: "dispatch" };
    const result: DispatchResult = await dispatchDecision(
      { ctx, aiRunId: runId, decision, body, actions },
      {
        conversations: ports.conversations,
        messages: ports.messages,
        outbox: ports.outbox,
        aiDrafts: ports.aiDrafts,
        uow: ports.uow,
        clock: ports.clock,
        ids: ports.ids,
      },
    );
    switch (result.kind) {
      case "sent":
        return { status: "sent", runId, messageId: result.messageId };
      case "draft":
        return { status: "draft", runId, draftId: result.draftId, reason: result.reason };
      case "escalated":
        return { status: "escalated", runId, draftId: result.draftId, reason: result.reason };
      case "error":
        return { status: "error", runId, stage: "dispatch", code: result.code, retryable: true };
    }
  };

  // Guardas deterministas previas al modelo: datos internos se escalan sin gastar tokens.
  if (detectInternalDataRequest(ctx.customerText)) {
    return dispatch({ kind: "escalate", reasons: ["internal_data_request"] }, null, []);
  }
  const injectionSuspected = detectPromptInjection(ctx.customerText);

  if (seleccion.kind === "flujo") {
    state.stage = "generator";
    state.motor = "flujo";
    state.flujo = { slug: seleccion.slug, version: seleccion.version, flowVersionId: seleccion.flowVersionId, agentes: seleccion.agentes };
    const turno: ResultadoTurnoFlujo = await ejecutarTurnoFlujo({
      flow: seleccion.flow,
      catalog: seleccion.catalog,
      tools: seleccion.tools,
      llmPara: seleccion.llmPara,
      contexto: contextoDeFlujo(seleccion.catalog.agents.values(), {
        customerText: ctx.customerText,
        window: ctx.window,
        contactName: ctx.contactName,
        contactSegment: ctx.contactSegment,
        projectName: ctx.projectName,
      }),
      texto: ctx.customerText,
      toolContext: {
        organizationId: ctx.organizationId,
        projectId: ctx.projectId,
        clock: ports.clock,
        catalog: ports.catalog,
        projects: ports.projects,
        documents: ports.documents,
        staleAfterDays: config.staleAfterDays,
        agenteDeCliente: true,
      },
      clock: ports.clock,
      timers,
      pricing: config.pricing,
      registrarCoste: async (microUsd) => {
        state.costMicroUsd += microUsd;
        await ports.budget.record(ctx.organizationId, day(), microUsd);
      },
      validacion: {
        prohibitedTerms: config.persona.prohibitedTerms,
        language: config.language,
        maxTextLength: config.channelMaxTextLength,
        allowedDigits: ctx.allowedDigits,
        internalNotes: ctx.internalNotes,
        staleAfterDays: config.staleAfterDays,
      },
    });
    state.recorrido = turno.recorrido;
    state.findings = turno.hallazgos;
    if (turno.ok && turno.replyText !== null) {
      // Un flujo nunca envía: su respuesta va como borrador, o escala si el validador la bloquea.
      return dispatch(decisionDeFlujo(turno.hallazgos), turno.replyText, []);
    }
    // Flujo no utilizable: se registra el motivo y el turno continúa con el pipeline E9.
    state.motor = "e9";
    state.findings = [];
    state.motivoFallback = turno.fallo
      ? `${turno.fallo.codigo}${turno.fallo.nodoId ? ` en ${turno.fallo.nodoId}` : ""}`
      : "FLOW_SIN_RESPUESTA";
    state.stage = "context";
  }

  state.stage = "analyzer";
  const analyzed = await runAnalyzer(ctx, modelDeps(ports.llm));
  if (!analyzed.ok) return fail("analyzer", analyzed.error);
  const analysis: AnalyzerOutput = analyzed.value;
  if (analysis.requiresHuman || analysis.sentiment === "hostile") {
    return dispatch({ kind: "escalate", reasons: ["analyzer_requires_human"] }, null, []);
  }

  const toolCtx: ToolContext = {
    organizationId: ctx.organizationId,
    projectId: ctx.projectId,
    clock: ports.clock,
    catalog: ports.catalog,
    projects: ports.projects,
    documents: ports.documents,
    staleAfterDays: config.staleAfterDays,
  };

  let feedback: string | null = null;
  let attempt = 0;
  for (;;) {
    state.stage = "generator";
    const generated = await runGenerator(
      { ctx, analysis, feedback },
      {
        model: modelDeps(ports.llm),
        tools: toolCtx,
        maxToolSteps: config.maxToolSteps ?? MAX_TOOL_STEPS,
        maxTextLength: config.channelMaxTextLength,
      },
    );
    if (!generated.ok) {
      if (generated.error.code === "TOOL_LIMIT") {
        return dispatch({ kind: "escalate", reasons: ["tool_limit"] }, null, []);
      }
      return fail("generator", generated.error);
    }
    const candidate = generated.value.output;
    const trace = generated.value.trace;
    state.toolCalls.push(...trace);

    state.stage = "validator";
    const toolFigures: Figure[] = trace.flatMap((t) => t.result.figures);
    const findings: Finding[] = validateDeterministic({
      reply: candidate.replyText,
      toolFigures,
      toolSkus: trace.flatMap((t) => t.result.skus),
      toolValues: trace.map((t) => t.result),
      prohibitedTerms: config.persona.prohibitedTerms,
      maxTextLength: config.channelMaxTextLength,
      allowedDigits: ctx.allowedDigits,
      internalNotes: ctx.internalNotes,
      language: config.language,
      staleAfterDays: config.staleAfterDays,
    });

    let verdict: "approve" | "rewrite" | "escalate";
    if (hasBlock(findings)) {
      verdict = attempt === 0 ? "rewrite" : "escalate";
    } else if (ports.judge) {
      const judged = await callModel(
        "validator",
        JudgeOutput,
        [
          { role: "system", content: JUDGE_SYSTEM },
          {
            role: "user",
            content: `${wrapData("borrador", {}, candidate.replyText)}\n${conversationBlock(ctx.window)}`,
          },
        ],
        [],
        modelDeps(ports.judge),
      );
      if (!judged.ok) {
        findings.push({ ruleCode: "JUDGE_UNAVAILABLE", severity: "warn", detail: { code: judged.error.code } });
        verdict = "approve";
      } else {
        const j = judged.value;
        if (j.tone !== "ok") findings.push({ ruleCode: "JUDGE_TONE", severity: "warn", detail: { tone: j.tone } });
        if (j.overpromise || j.mentionsUnverifiedFact) {
          findings.push({ ruleCode: "JUDGE_FLAG", severity: "warn", detail: { overpromise: j.overpromise, unverified: j.mentionsUnverifiedFact } });
        }
        verdict = j.verdict === "rewrite" && attempt > 0 ? "escalate" : j.verdict;
      }
    } else {
      verdict = "approve";
    }
    state.findings = findings;

    if (verdict === "rewrite" && attempt < config.maxRewrites) {
      attempt += 1;
      state.rewrites = attempt;
      feedback = feedbackFor(findings);
      continue;
    }
    if (verdict !== "approve") {
      return dispatch({ kind: "escalate", reasons: ["validator_rejected"] }, candidate.replyText, candidate.actions);
    }

    const budgetNow = budgetState(await ports.budget.spentOn(ctx.organizationId, day()), config.dailyLimitMicroUsd);
    const decision = decide({
      analysis,
      output: candidate,
      findings,
      windowOpen: ctx.windowOpen,
      budget: budgetNow,
      injectionSuspected,
      persona: config.persona,
    });
    return dispatch(decision, candidate.replyText, candidate.actions);
  }
}
