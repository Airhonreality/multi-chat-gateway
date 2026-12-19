import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { exportConversations } from "@agency/core";
import { getRuntime } from "@/lib/runtime";
import { requireSession } from "@/lib/auth/guard";
import { readBody, useCaseError } from "@/lib/api";

/** Máximo de conversaciones en una selección. "Todas" no tiene límite. */
const MAX_SELECTED_CONVERSATIONS = 1000;

const Body = z
  .object({
    scope: z.enum(["all", "selected"]),
    conversationIds: z.array(z.string().min(8).max(64)).max(MAX_SELECTED_CONVERSATIONS).optional(),
    format: z.enum(["json", "txt"]),
    /** Zona horaria IANA del navegador del operador. */
    timeZone: z.string().min(1).max(64).optional(),
  })
  .superRefine((body, ctx) => {
    if (body.scope === "selected" && (body.conversationIds?.length ?? 0) === 0) {
      ctx.addIssue({ code: "custom", message: "Elige al menos una conversación", path: ["conversationIds"] });
    }
  });

/**
 * POST /api/export/conversations : descarga de conversaciones para entrenar un agente.
 * Cuerpo: { scope: "all" | "selected", conversationIds?, format: "json" | "txt", timeZone? }.
 * Misma guardia que la bandeja (inbox:read). Responde con el archivo como descarga.
 */
export async function POST(request: NextRequest) {
  const guard = await requireSession(request, "inbox:read");
  if (!guard.ok) return guard.response;
  const { session } = guard;
  const body = await readBody(request, Body);
  if (!body.ok) return body.response;
  const { container } = await getRuntime();

  const result = await exportConversations(
    {
      organizationId: session.organizationId,
      conversationIds: body.data.scope === "all" ? "all" : (body.data.conversationIds ?? []),
      format: body.data.format,
      timeZone: body.data.timeZone,
    },
    {
      conversations: container.conversations,
      messages: container.messages,
      contacts: container.contacts,
      clock: container.clock,
    },
  );
  if (!result.ok) return useCaseError(result.error);

  const out = result.value;
  return new NextResponse(out.content, {
    status: 200,
    headers: {
      "Content-Type": out.mimeType,
      "Content-Disposition": `attachment; filename="${out.filename}"`,
      "Cache-Control": "no-store",
      "X-Conversaciones-No-Encontradas": String(out.missingIds.length),
      "X-Conversaciones-Exportadas": String(out.conversationCount),
      "X-Mensajes-Exportados": String(out.messageCount),
    },
  });
}
