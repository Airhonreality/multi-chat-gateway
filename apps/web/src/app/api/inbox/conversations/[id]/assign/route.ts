import { type NextRequest } from "next/server";
import { z } from "zod";
import { assignConversation } from "@agency/core";
import { getRuntime } from "@/lib/runtime";
import { requireSession } from "@/lib/auth/guard";
import { readBody, useCaseError, viewAfter } from "@/lib/api";

const Body = z.object({ assigned: z.boolean() });

/** POST /api/inbox/conversations/:id/assign : asignar o quitar la conversación al operador. */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const guard = await requireSession(request, "inbox:operate");
  if (!guard.ok) return guard.response;
  const { session } = guard;
  const { id } = await params;
  const body = await readBody(request, Body);
  if (!body.ok) return body.response;
  const { container } = await getRuntime();

  const result = await assignConversation(
    {
      organizationId: session.organizationId,
      conversationId: id,
      membershipId: body.data.assigned ? session.membershipId : null,
    },
    container,
  );
  if (!result.ok) return useCaseError(result.error);
  return viewAfter(container, id, session.organizationId);
}
