import { type NextRequest } from "next/server";
import { z } from "zod";
import { moveStage } from "@agency/core";
import { getRuntime } from "@/lib/runtime";
import { requireSession } from "@/lib/auth/guard";
import { readBody, useCaseError } from "@/lib/api";
import { NextResponse } from "next/server";

const Body = z.object({
  toStageId: z.string().uuid("Etapa no válida"),
  /** Etapa que vio el operador; si no coincide con la actual, la operación se rechaza. */
  expectedStageId: z.string().uuid().nullable().optional(),
});

/** POST /api/crm/contacts/:id/stage : mueve el contacto a otra etapa (transición validada y auditada). */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const guard = await requireSession(request, "inbox:operate");
  if (!guard.ok) return guard.response;
  const { session } = guard;
  const { id } = await params;
  const body = await readBody(request, Body);
  if (!body.ok) return body.response;
  const { container } = await getRuntime();

  const result = await moveStage(
    {
      organizationId: session.organizationId,
      target: { kind: "contact", contactId: id },
      toStageId: body.data.toStageId,
      expectedStageId: body.data.expectedStageId,
      actorMembershipId: session.membershipId,
    },
    container,
  );
  if (!result.ok) return useCaseError(result.error);
  return NextResponse.json({
    fromStageId: result.value.fromStageId,
    toStageId: result.value.toStageId,
    segment: result.value.segment,
    auditId: result.value.auditId,
  });
}
