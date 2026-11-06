import { type NextRequest } from "next/server";
import { z } from "zod";
import { dispatchMessage, relayOutbox } from "@agency/core";
import { getRuntime } from "@/lib/runtime";
import { DEMO_MEMBERSHIP_ID, DEMO_ORG_ID } from "@/lib/inbox-view";
import { readBody, useCaseError, viewAfter } from "@/lib/api";

const Body = z.object({
  text: z.string().max(4096),
  expectedVersion: z.number().int().nonnegative().nullable().optional(),
});

/**
 * POST /api/inbox/conversations/:id/messages
 * Caso de uso: responder desde el operador. Después se ejecuta el relay del outbox, de modo
 * que la respuesta ya trae el estado de entrega (sent, unknown o failed).
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const body = await readBody(request, Body);
  if (!body.ok) return body.response;
  const { container } = await getRuntime();

  const result = await dispatchMessage(
    {
      organizationId: DEMO_ORG_ID,
      conversationId: id,
      intent: { kind: "text", text: body.data.text },
      actor: "human",
      expectedVersion: body.data.expectedVersion ?? null,
      actorMembershipId: DEMO_MEMBERSHIP_ID,
    },
    container,
  );
  if (!result.ok) return useCaseError(result.error);

  await relayOutbox({ workerId: "web", limit: 20 }, container);
  return viewAfter(container, id);
}
