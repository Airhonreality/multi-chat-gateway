import { type NextRequest } from "next/server";
import { getContactDetail } from "@agency/core";
import { getRuntime } from "@/lib/runtime";
import { requireSession } from "@/lib/auth/guard";
import { useCaseError } from "@/lib/api";
import { NextResponse } from "next/server";

/** GET /api/crm/contacts/:id : ficha con etapa, notas y auditoría de la etapa. */
export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const guard = await requireSession(request, "inbox:read");
  if (!guard.ok) return guard.response;
  const { session } = guard;
  const { id } = await params;
  const { container } = await getRuntime();
  const result = await getContactDetail({ organizationId: session.organizationId, contactId: id }, container);
  if (!result.ok) return useCaseError(result.error);
  const { contact, stage, notes, audit } = result.value;
  return NextResponse.json({
    contact: {
      id: contact.id,
      displayName: contact.displayName,
      segment: contact.segment,
      stageId: contact.stageId,
      stageName: stage?.name ?? null,
      tags: contact.tags,
      ownerMembershipId: contact.ownerMembershipId ?? null,
    },
    notes: notes.map((n) => ({ id: n.id, body: n.body, createdAt: n.createdAt.toISOString() })),
    audit: audit.map((e) => ({
      id: e.id,
      action: e.action,
      actorType: e.actorType,
      actorId: e.actorId,
      before: e.before,
      after: e.after,
      occurredAt: e.occurredAt.toISOString(),
    })),
  });
}
