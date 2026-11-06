import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import {
  buildSimulatedInbound,
  conversationKeyOf,
  inboundEventId,
  type InboundJobData,
} from "@agency/mock";
import { getRuntime } from "@/lib/runtime";
import { ensureMockJobs } from "@/lib/inngest/mock-jobs";
import { requireSession } from "@/lib/auth/guard";
import { readBody } from "@/lib/api";
import { simulateInboundEnabled } from "./gate";

const BodySchema = z.object({
  conversationId: z.uuid(),
  text: z.string().trim().min(1).max(1_000),
  /** Mismo valor = mismo evento del proveedor (reenvío). Si se omite, es un evento nuevo. */
  providerEventId: z.string().min(1).max(200).optional(),
});

/**
 * POST /api/realtime/simulate-inbound: entrega un mensaje entrante simulado a una conversación
 * existente, por el mismo trabajo `inbound.received` que usa Inngest. Solo en modo mock fuera de
 * producción; en cualquier otro caso responde 404.
 */
export async function POST(request: NextRequest) {
  const guard = await requireSession(request, "admin:manage");
  if (!guard.ok) return guard.response;
  const { session } = guard;
  // Solo DATA_MODE=mock y fuera de producción. Antes de tocar el runtime: en live no hay adaptadores.
  if (!simulateInboundEnabled(process.env)) {
    return NextResponse.json({ error: { code: "NOT_FOUND", message: "Recurso no encontrado" } }, { status: 404 });
  }
  const { container } = await getRuntime();

  const body = await readBody(request, BodySchema);
  if (!body.ok) return body.response;

  const conversation = await container.conversations.findById(body.data.conversationId, session.organizationId);
  if (!conversation) return NextResponse.json({ error: { code: "NOT_FOUND", message: "Conversación no encontrada" } }, { status: 404 });

  const contact = conversation.contactId
    ? await container.contacts.findById(conversation.contactId, session.organizationId)
    : null;
  if (!contact?.phoneE164) {
    return NextResponse.json(
      { error: { code: "NO_CONTACT", message: "El contacto no tiene teléfono de canal" } },
      { status: 422 },
    );
  }
  const providerEventId = body.data.providerEventId ?? `sim-${crypto.randomUUID()}`;
  const event = buildSimulatedInbound(conversation, {
    providerEventId,
    text: body.data.text,
    occurredAt: container.clock.now(),
    displayName: contact.displayName,
    externalContactId: contact.phoneE164,
  });

  ensureMockJobs(container);
  const started = performance.now();
  await container.jobs.emit({
    id: inboundEventId(event),
    name: "inbound.received",
    data: { conversationKey: conversationKeyOf(event), event } satisfies InboundJobData,
  });
  const processingMs = Math.round(performance.now() - started);

  // El procesamiento no devuelve el resultado por el JobPort: se localiza el mensaje por su clientRef.
  const stored = (await container.messages.findByConversation(conversation.id, session.organizationId)).find(
    (m) => m.clientRef === providerEventId,
  );
  return NextResponse.json({
    accepted: true,
    providerEventId,
    messageId: stored?.id ?? null,
    seq: stored?.seq ?? null,
    processingMs,
  });
}
