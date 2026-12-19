import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { dispatchMessage, relayOutbox } from "@agency/core";
import { getRuntime } from "@/lib/runtime";
import { requireSession } from "@/lib/auth/guard";
import { readBody, useCaseError } from "@/lib/api";
import { buildInboxView } from "@/lib/inbox-view";

const Body = z.object({
  text: z.string().max(4096),
  expectedVersion: z.number().int().nonnegative().nullable().optional(),
});

/**
 * POST /api/inbox/conversations/:id/messages
 * Caso de uso: responder desde el operador. Después se ejecuta el relay del outbox, de modo
 * que la respuesta ya trae el estado de entrega (sent, unknown o failed). `modeChanged` indica
 * que el envío pasó la conversación de IA activa a modo humano (D-15), para mostrar el aviso.
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const guard = await requireSession(request, "inbox:operate");
  if (!guard.ok) return guard.response;
  const { session } = guard;
  const { id } = await params;
  const body = await readBody(request, Body);
  if (!body.ok) return body.response;
  const { container } = await getRuntime();

  const result = await dispatchMessage(
    {
      organizationId: session.organizationId,
      conversationId: id,
      intent: { kind: "text", text: body.data.text },
      actor: "human",
      expectedVersion: body.data.expectedVersion ?? null,
      actorMembershipId: session.membershipId,
    },
    container,
  );
  if (!result.ok) return useCaseError(result.error);

  await relayOutbox({ workerId: "web", limit: 20 }, container);
  return NextResponse.json({
    view: await buildInboxView(container, id, session.organizationId),
    modeChanged: result.value.modeChanged,
  });
}
