import { type NextRequest } from "next/server";
import { z } from "zod";
import { approveAiDraft, rejectAiDraft, relayOutbox } from "@agency/core";
import { getRuntime } from "@/lib/runtime";
import { requireSession } from "@/lib/auth/guard";
import { readBody, useCaseError, viewAfter } from "@/lib/api";

const Body = z.discriminatedUnion("decision", [
  z.object({ decision: z.literal("approve"), editedBody: z.string().max(4096).nullable().optional() }),
  z.object({ decision: z.literal("reject") }),
]);

/** POST /api/inbox/drafts/:id/decision : aprobar (con o sin edición) o rechazar un borrador. */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const guard = await requireSession(request, "inbox:operate");
  if (!guard.ok) return guard.response;
  const { session } = guard;
  const { id } = await params;
  const body = await readBody(request, Body);
  if (!body.ok) return body.response;
  const { container } = await getRuntime();

  if (body.data.decision === "reject") {
    const rejected = await rejectAiDraft(
      { organizationId: session.organizationId, draftId: id, actorMembershipId: session.membershipId },
      container,
    );
    if (!rejected.ok) return useCaseError(rejected.error);
  } else {
    const approved = await approveAiDraft(
      {
        organizationId: session.organizationId,
        draftId: id,
        editedBody: body.data.editedBody ?? null,
        actorMembershipId: session.membershipId,
      },
      container,
    );
    if (!approved.ok) return useCaseError(approved.error);
    await relayOutbox({ workerId: "web", limit: 20 }, container);
  }

  const draft = await container.aiDrafts.findById(id, session.organizationId);
  return viewAfter(container, draft?.conversationId ?? null, session.organizationId);
}
