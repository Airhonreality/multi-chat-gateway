import { type NextRequest } from "next/server";
import { relayOutbox, retryMessage } from "@agency/core";
import { getRuntime } from "@/lib/runtime";
import { DEMO_MEMBERSHIP_ID, DEMO_ORG_ID } from "@/lib/inbox-view";
import { useCaseError, viewAfter } from "@/lib/api";

/** POST /api/inbox/messages/:id/retry : reenvía el texto de un mensaje fallido. */
export async function POST(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { container } = await getRuntime();

  const result = await retryMessage(
    { organizationId: DEMO_ORG_ID, messageId: id, actorMembershipId: DEMO_MEMBERSHIP_ID },
    container,
  );
  if (!result.ok) return useCaseError(result.error);

  await relayOutbox({ workerId: "web", limit: 20 }, container);
  const message = await container.messages.findById(id, DEMO_ORG_ID);
  return viewAfter(container, message?.conversationId ?? null);
}
