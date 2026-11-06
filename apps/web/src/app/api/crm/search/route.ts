import { NextResponse, type NextRequest } from "next/server";
import { allowedStageTargets, searchContacts, type PipelineStageKind } from "@agency/core";
import { getRuntime } from "@/lib/runtime";
import { requireSession } from "@/lib/auth/guard";
import type { ContactSearchResult } from "@/components/inbox/crm-types";

/** GET /api/crm/search?q=…&limit=… : búsqueda global de contactos (Cmd+K) con etapas válidas. */
export async function GET(request: NextRequest) {
  const guard = await requireSession(request, "inbox:read");
  if (!guard.ok) return guard.response;
  const { session } = guard;
  const { container } = await getRuntime();
  const params = request.nextUrl.searchParams;
  const limit = Number(params.get("limit") ?? "");
  const out = await searchContacts(
    {
      organizationId: session.organizationId,
      query: params.get("q") ?? "",
      limit: Number.isFinite(limit) && limit > 0 ? limit : undefined,
    },
    container,
  );
  const body: ContactSearchResult = {
    stages: out.stages.map((s) => ({ id: s.id, name: s.name, kind: s.kind as PipelineStageKind })),
    hits: out.hits.map((h) => {
      const targets = new Set(allowedStageTargets(h.stageKind));
      return {
        contactId: h.contactId,
        displayName: h.displayName,
        phoneE164: h.phoneE164,
        stageId: h.stageId,
        stageName: h.stageName,
        stageKind: h.stageKind,
        allowedStageIds: out.stages.filter((s) => targets.has(s.kind as PipelineStageKind)).map((s) => s.id),
      };
    }),
  };
  return NextResponse.json(body);
}
