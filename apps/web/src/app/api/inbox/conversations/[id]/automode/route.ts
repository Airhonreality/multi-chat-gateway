import { type NextRequest } from "next/server";
import { z } from "zod";
import { setAutomode } from "@agency/core";
import { getRuntime } from "@/lib/runtime";
import { requireSession } from "@/lib/auth/guard";
import { readBody, useCaseError, viewAfter } from "@/lib/api";

const Body = z.object({
  automode: z.enum(["AI_ON", "HUMAN"]),
  expectedVersion: z.number().int().nonnegative().nullable().optional(),
});

/** POST /api/inbox/conversations/:id/automode : activar o desactivar la IA. */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const guard = await requireSession(request, "inbox:operate");
  if (!guard.ok) return guard.response;
  const { session } = guard;
  const { id } = await params;
  const body = await readBody(request, Body);
  if (!body.ok) return body.response;
  const { container } = await getRuntime();

  const result = await setAutomode(
    {
      organizationId: session.organizationId,
      conversationId: id,
      automode: body.data.automode,
      reason: null,
      actorMembershipId: session.membershipId,
      expectedVersion: body.data.expectedVersion ?? null,
    },
    container,
  );
  if (!result.ok) return useCaseError(result.error);
  return viewAfter(container, id, session.organizationId);
}
