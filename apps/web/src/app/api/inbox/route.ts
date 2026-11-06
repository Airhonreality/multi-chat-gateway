import { NextResponse, type NextRequest } from "next/server";
import { getRuntime } from "@/lib/runtime";
import { buildInboxView } from "@/lib/inbox-view";

/** GET /api/inbox?conversationId=… : vista de la bandeja (lista y conversación abierta). */
export async function GET(request: NextRequest) {
  const { container } = await getRuntime();
  const conversationId = request.nextUrl.searchParams.get("conversationId");
  return NextResponse.json({ view: await buildInboxView(container, conversationId) });
}
