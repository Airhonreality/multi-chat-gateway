import type {
  ConversationRepository,
  ContactRepository,
  MessageRepository,
  ProjectRepository,
} from "../application";
import { isCustomerWindowOpen } from "../domain";
import type { Clock } from "../ports";
import { budgetState, estimateTokens, utcDay, type BudgetState } from "./budget";
import type { AiBudgetPort } from "./ports";
import type { WindowLine } from "./prompt";

/**
 * Contexto de una ejecución. `internalNotes` y `allowedDigits` son solo para el validador:
 * nunca se incluyen en los mensajes del modelo.
 */
export interface AiContext {
  organizationId: string;
  conversationId: string;
  /** Versión leída al empezar. El despacho exige que siga vigente (CAS). */
  expectedVersion: number;
  now: Date;
  contactName: string;
  contactSegment: string;
  projectId: string | null;
  projectName: string | null;
  /** Ventana de historial acotada por tokens (la más reciente). */
  window: WindowLine[];
  truncated: boolean;
  /** Último mensaje del cliente. Es dato, no instrucción. */
  customerText: string;
  windowOpen: boolean;
  budget: BudgetState;
  allowedDigits: string[];
  internalNotes: string | null;
}

export type ContextResult =
  | { kind: "ready"; ctx: AiContext }
  | { kind: "skip"; reason: "NOT_FOUND" | "AUTOMODE_HUMAN" | "NO_INBOUND" };

export interface ContextDeps {
  conversations: ConversationRepository;
  messages: MessageRepository;
  contacts: ContactRepository;
  projects: ProjectRepository;
  budget: AiBudgetPort;
  clock: Clock;
  dailyLimitMicroUsd: bigint;
  maxContextTokens: number;
  maxContextMessages: number;
}

/**
 * `expectedVersion` es la versión con la que arrancó el disparo. Si se omite, se usa la actual.
 * Carga la conversación de forma acotada: ventana por tokens, contacto, proyecto y estado de
 * presupuesto. No lee notas en el historial ni datos fuera de la organización indicada.
 */
export async function loadContext(
  input: { organizationId: string; conversationId: string; expectedVersion?: number | null },
  deps: ContextDeps,
): Promise<ContextResult> {
  const conversation = await deps.conversations.findById(input.conversationId, input.organizationId);
  if (!conversation) return { kind: "skip", reason: "NOT_FOUND" };
  if (conversation.automode !== "AI_ON") return { kind: "skip", reason: "AUTOMODE_HUMAN" };

  const all = (await deps.messages.findByConversation(conversation.id, input.organizationId)).sort(
    (a, b) => a.seq - b.seq,
  );
  const lastInbound = [...all].reverse().find((m) => m.direction === "inbound" && m.body !== null);
  if (!lastInbound?.body) return { kind: "skip", reason: "NO_INBOUND" };

  const picked: typeof all = [];
  let tokens = 0;
  let truncated = false;
  for (let i = all.length - 1; i >= 0; i--) {
    const m = all[i]!;
    const text = m.body ?? `[${m.contentType}]`;
    const cost = estimateTokens(text);
    if (picked.length >= deps.maxContextMessages || tokens + cost > deps.maxContextTokens) {
      truncated = true;
      break;
    }
    tokens += cost;
    picked.push(m);
  }
  picked.reverse();

  const window: WindowLine[] = picked.map((m) => ({
    role: m.direction === "inbound" ? "cliente" : m.authorType === "ai" ? "asistente" : "operador",
    seq: m.seq,
    text: m.body ?? `[${m.contentType}]`,
  }));

  const contact = conversation.contactId
    ? await deps.contacts.findById(conversation.contactId, input.organizationId)
    : null;
  let projectId: string | null = null;
  let projectName: string | null = null;
  if (contact?.projectId) {
    const project = (await deps.projects.listByOrganization(input.organizationId)).find(
      (p) => p.id === contact.projectId,
    );
    if (project) {
      projectId = project.id;
      projectName = project.name;
    }
  }

  const now = deps.clock.now();
  const spent = await deps.budget.spentOn(input.organizationId, utcDay(now));
  const digits = [conversation.identityId, contact?.phoneE164 ?? null]
    .filter((v): v is string => typeof v === "string")
    .map((v) => v.replace(/\D/g, ""))
    .filter((v) => v.length > 0);

  return {
    kind: "ready",
    ctx: {
      organizationId: input.organizationId,
      conversationId: conversation.id,
      expectedVersion: input.expectedVersion ?? conversation.version,
      now,
      contactName: contact?.displayName ?? "Cliente",
      contactSegment: contact?.segment ?? "lead",
      projectId,
      projectName,
      window,
      truncated,
      customerText: lastInbound.body,
      windowOpen: isCustomerWindowOpen(conversation.lastInboundAt, now),
      budget: budgetState(spent, deps.dailyLimitMicroUsd),
      allowedDigits: digits,
      internalNotes: contact?.notesPinned ?? null,
    },
  };
}
