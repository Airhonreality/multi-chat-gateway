import { type NextRequest } from "next/server";
import { relayOutbox, retryMessage } from "@agency/core";
import { getRuntime } from "@/lib/runtime";
import { requireSession } from "@/lib/auth/guard";
import { useCaseError, viewAfter } from "@/lib/api";

/** POST /api/inbox/messages/:id/retry : reenvía el texto de un mensaje fallido. */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const guard = await requireSession(request, "inbox:operate");
  if (!guard.ok) return guard.response;
  const { session } = guard;
  const { id } = await params;
  const { container } = await getRuntime();

  const result = await retryMessage(
    { organizationId: session.organizationId, messageId: id, actorMembershipId: session.membershipId },
    container,
  );
  if (!result.ok) return useCaseError(result.error);

  await relayOutbox({ workerId: "web", limit: 20 }, container);
  const message = await container.messages.findById(id, session.organizationId);
  return viewAfter(container, message?.conversationId ?? null, session.organizationId);
}
