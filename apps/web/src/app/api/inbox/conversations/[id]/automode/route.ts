import { type NextRequest } from "next/server";
import { z } from "zod";
import { setAutomode } from "@agency/core";
import { getRuntime } from "@/lib/runtime";
import { DEMO_MEMBERSHIP_ID, DEMO_ORG_ID } from "@/lib/inbox-view";
import { readBody, useCaseError, viewAfter } from "@/lib/api";

const Body = z.object({
  automode: z.enum(["AI_ON", "HUMAN"]),
  expectedVersion: z.number().int().nonnegative().nullable().optional(),
});

/** POST /api/inbox/conversations/:id/automode : activar o desactivar la IA. */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const body = await readBody(request, Body);
  if (!body.ok) return body.response;
  const { container } = await getRuntime();

  const result = await setAutomode(
    {
      organizationId: DEMO_ORG_ID,
      conversationId: id,
      automode: body.data.automode,
      reason: null,
      actorMembershipId: DEMO_MEMBERSHIP_ID,
      expectedVersion: body.data.expectedVersion ?? null,
    },
    container,
  );
  if (!result.ok) return useCaseError(result.error);
  return viewAfter(container, id);
}
