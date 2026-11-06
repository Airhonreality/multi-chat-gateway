import { NextResponse, type NextRequest } from "next/server";
import { getRuntime } from "@/lib/runtime";
import { buildInboxView } from "@/lib/inbox-view";
import { requireSession } from "@/lib/auth/guard";

/** GET /api/inbox?conversationId=… : vista de la bandeja (lista y conversación abierta). */
export async function GET(request: NextRequest) {
  const guard = await requireSession(request, "inbox:read");
  if (!guard.ok) return guard.response;
  const { session } = guard;
  const { container } = await getRuntime();
  const conversationId = request.nextUrl.searchParams.get("conversationId");
  return NextResponse.json({ view: await buildInboxView(container, conversationId, session.organizationId) });
}
