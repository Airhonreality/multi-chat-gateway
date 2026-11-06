import {
  ingestInbound,
  relayOutbox,
  type ApplicationPorts,
  type ChannelPort,
  type Clock,
  type IdGenerator,
  type IngestInboundOutput,
  type JobPort,
  type RealtimePort,
  type RelayOutboxOutput,
  type RetryPolicy,
  type UseCaseError,
} from "@agency/core";
import {
  InboundEventV1,
  type RealtimeEventV1,
} from "@agency/contracts";

/**
 * Trabajos del modo mock. Son las mismas funciones que llaman las funciones de Inngest en
 * apps/web: el JobPort en proceso las ejecuta de forma síncrona y las pruebas las llaman
 * directamente. Así la lógica de procesamiento vive en un solo sitio.
 */

export const JOB_NAMES = {
  inboundReceived: "inbound.received",
  outboxKick: "outbox.kick",
} as const;

export const conversationChannel = (conversationId: string): string => `conv:${conversationId}`;
export const inboxChannel = (organizationId: string): string => `org:${organizationId}:inbox`;

/** Dependencias de los trabajos: los puertos de datos, el canal, el realtime y el reloj. */
export type MockJobDeps = Pick<
  ApplicationPorts,
  "conversations" | "messages" | "outbox" | "inboundEvents" | "contacts"
> & {
  channel: ChannelPort;
  realtime: RealtimePort;
  clock: Clock;
  ids: IdGenerator;
  retry?: RetryPolicy;
  random?: () => number;
};

export interface InboundJobData {
  /** Clave de concurrencia de Inngest: una conversación se procesa en serie. */
  conversationKey: string;
  event: InboundEventV1;
}

export interface InboundJobResult {
  isDuplicate: boolean;
  conversationId: string | null;
  messageId: string | null;
  seq: number | null;
}

export class JobFailedError extends Error {
  constructor(readonly useCaseError: UseCaseError) {
    super(useCaseError.message);
    this.name = "JobFailedError";
  }
}

/** Clave de concurrencia de un evento entrante: (canal, identidad externa). */
export function conversationKeyOf(event: InboundEventV1): string {
  return `${event.channelId}:${event.externalContactId}`;
}

/** Id de evento para Inngest: deduplica el mismo webhook dentro de su ventana. */
export function inboundEventId(event: InboundEventV1): string {
  return `inbound:${event.channelId}:${event.providerEventId}`;
}

function envelope(
  deps: Pick<MockJobDeps, "clock" | "ids">,
  p: { type: string; organizationId: string; conversationId?: string | undefined; seq?: number | undefined; payload: unknown },
): RealtimeEventV1 {
  return {
    v: 1,
    type: p.type,
    organizationId: p.organizationId,
    conversationId: p.conversationId,
    seq: p.seq,
    correlationId: deps.ids.next(),
    emittedAt: deps.clock.now().toISOString(),
    payload: p.payload,
  };
}

/**
 * Procesa un evento entrante: ingesta idempotente y, solo si creó mensaje, publicación de
 * realtime después del commit (doc 03, 3 y 6.3).
 */
export async function processInboundJob(
  deps: MockJobDeps,
  data: InboundJobData,
  options: { resumeUnprocessed?: boolean } = {},
): Promise<InboundJobResult> {
  const { event } = data;
  const result = await ingestInbound(
    {
      event,
      organizationId: event.organizationId,
      channelId: event.channelId,
      signatureVerified: true,
    },
    deps,
    options,
  );
  if (!result.ok) throw new JobFailedError(result.error);
  const out: IngestInboundOutput = result.value;
  if (out.isDuplicate || out.conversationId === null || out.messageId === null) {
    return { isDuplicate: true, conversationId: null, messageId: null, seq: null };
  }

  const message = await deps.messages.findById(out.messageId, event.organizationId);
  const seq = message?.seq ?? null;
  await deps.realtime.publish(
    conversationChannel(out.conversationId),
    envelope(deps, {
      type: "message.created",
      organizationId: event.organizationId,
      conversationId: out.conversationId,
      seq: seq ?? undefined,
      payload: { messageId: out.messageId, direction: "inbound" },
    }),
  );
  await deps.realtime.publish(
    inboxChannel(event.organizationId),
    envelope(deps, {
      type: "conversation.updated",
      organizationId: event.organizationId,
      conversationId: out.conversationId,
      payload: { reason: "inbound" },
    }),
  );
  return { isDuplicate: false, conversationId: out.conversationId, messageId: out.messageId, seq };
}

/**
 * Barrido de reconciliación (inbound.reconcile): reprocesa eventos crudos sin `processed_at`
 * con antigüedad mayor que `olderThanMinutes`. Es seguro repetirlo: ingestInbound no crea un
 * segundo mensaje para un evento ya ingerido.
 */
export async function inboundReconcileJob(
  deps: MockJobDeps,
  olderThanMinutes = 1,
): Promise<{ reprocessed: number; skipped: number }> {
  const pending = await deps.inboundEvents.findUnprocessed(olderThanMinutes);
  let reprocessed = 0;
  let skipped = 0;
  for (const raw of pending) {
    const parsed = InboundEventV1.safeParse(raw.payloadRaw);
    if (!parsed.success) {
      skipped += 1;
      continue;
    }
    await processInboundJob(
      deps,
      { conversationKey: conversationKeyOf(parsed.data), event: parsed.data },
      { resumeUnprocessed: true },
    );
    reprocessed += 1;
  }
  return { reprocessed, skipped };
}

/** Relay del outbox con la política de reintentos (doc 03, 4.4). */
export async function outboxRelayJob(
  deps: MockJobDeps,
  workerId = "mock-worker",
  limit = 20,
): Promise<RelayOutboxOutput> {
  const result = await relayOutbox({ workerId, limit }, deps);
  if (!result.ok) throw new JobFailedError(result.error);
  return result.value;
}

/** Registra los manejadores de trabajos en el JobPort en proceso. Idempotente. */
export function attachMockJobHandlers(jobs: InProcessJobPort, deps: MockJobDeps): void {
  jobs.register(JOB_NAMES.inboundReceived, async (data) => {
    await processInboundJob(deps, data as InboundJobData);
  });
}

/**
 * Construye el evento entrante simulado de un contacto existente. `externalContactId` es el
 * teléfono E.164 del contacto (ver `channelIdentityId`): el mismo número que usaría el canal real.
 */
export function buildSimulatedInbound(
  conversation: { organizationId: string; channelId: string },
  p: {
    providerEventId: string;
    text: string;
    occurredAt: Date;
    displayName: string | null;
    externalContactId: string;
  },
): InboundEventV1 {
  return {
    schemaVersion: 1,
    organizationId: conversation.organizationId,
    channelId: conversation.channelId,
    provider: "simulated",
    providerEventId: p.providerEventId,
    providerMessageId: `sim-in-${p.providerEventId}`,
    externalContactId: p.externalContactId,
    contactDisplayName: p.displayName,
    occurredAt: p.occurredAt.toISOString(),
    direction: "inbound",
    content: { type: "text", text: p.text },
  };
}

/** Adaptador JobPort en proceso: ejecuta de inmediato el manejador registrado. */
export class InProcessJobPort implements JobPort {
  private handlers = new Map<string, (data: unknown) => Promise<void> | void>();
  private emitted: Array<{ id: string; name: string; data: unknown }> = [];

  register(name: string, handler: (data: unknown) => Promise<void> | void): void {
    this.handlers.set(name, handler);
  }

  async emit(event: { id: string; name: string; data: unknown }): Promise<void> {
    this.emitted.push({ ...event });
    const handler = this.handlers.get(event.name);
    if (!handler) return;
    await handler(event.data);
  }

  getEmitted(): Array<{ id: string; name: string; data: unknown }> {
    return [...this.emitted];
  }

  clear(): void {
    this.emitted = [];
  }
}

/**
 * Stub de source-sync (E10). No sincroniza nada: responde de forma explícita para que un
 * evento `source.sync` no aparezca como éxito. Se sustituye cuando haya conectores reales.
 */
export const NOT_IMPLEMENTED_STATUS = "NOT_IMPLEMENTED" as const;

export function sourceSyncJob(sourceId: string): {
  status: typeof NOT_IMPLEMENTED_STATUS;
  sourceId: string;
  synced: 0;
} {
  return { status: NOT_IMPLEMENTED_STATUS, sourceId, synced: 0 };
}

/**
 * Stub de ai-pipeline (E9). El motor de IA aún no existe en el repositorio: el trabajo se acepta,
 * se registra como no implementado y no envía nada. E9 sustituye este cuerpo por la llamada
 * al motor (contexto, analizador, generador, validador, política y despacho con CAS).
 */
export function aiPipelineJob(runId: string): {
  status: typeof NOT_IMPLEMENTED_STATUS;
  runId: string;
  dispatched: false;
} {
  return { status: NOT_IMPLEMENTED_STATUS, runId, dispatched: false };
}
