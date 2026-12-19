import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { channelIdentityId, dispatchMessage, relayOutbox } from "@agency/core";
import { getRuntime } from "@/lib/runtime";
import { readBody, useCaseError } from "@/lib/api";
import { esPeticionLocal } from "@/lib/local-only";

const Body = z
  .object({
    conversationId: z.string().min(1).optional(),
    jid: z.string().min(1).optional(),
    text: z.string().min(1).max(4096),
  })
  .refine((b) => (b.conversationId === undefined) !== (b.jid === undefined), {
    message: "Indica conversationId o jid (solo uno)",
  });

function errorLocal(status: number, code: string, message: string): NextResponse {
  return NextResponse.json({ error: { code, message } }, { status });
}

/**
 * POST /api/local/enviar — envío desde la terminal de este equipo. Sin sesión ni token: solo
 * atiende peticiones locales (403 si no). Usa la misma ruta que la bandeja: `dispatchMessage`
 * encola el mensaje en el outbox como operador del propietario y `relayOutbox` lo entrega.
 * Responde con el estado del caso de uso (`envio`) y el resumen del relay (`relay`).
 */
export async function POST(request: NextRequest): Promise<NextResponse> {
  if (!esPeticionLocal(request.headers)) {
    return errorLocal(403, "FORBIDDEN", "Solo se atiende desde este equipo (127.0.0.1).");
  }
  const body = await readBody(request, Body);
  if (!body.ok) return body.response;

  const { container } = await getRuntime();
  if (!("instance" in container)) return errorLocal(503, "NOT_LIVE", "La app no está en modo live.");
  const owner = await container.instance.ownerContext();
  if (!owner) return errorLocal(409, "NOT_INSTALLED", "La instalación aún no tiene propietario.");

  let conversationId = body.data.conversationId;
  if (conversationId === undefined) {
    const jid = body.data.jid!;
    const canal = (await container.instance.channelsOf(owner.organizationId)).find(
      (c) => c.provider === "baileys-gateway" && c.status !== "disabled",
    );
    if (!canal) return errorLocal(404, "NOT_FOUND", "No hay canal de WhatsApp (gateway) configurado.");
    const conversacion = await container.conversations.findByChannelIdentity(
      canal.id,
      channelIdentityId(owner.organizationId, jid),
    );
    if (!conversacion) return errorLocal(404, "NOT_FOUND", "No hay conversación para ese jid.");
    conversationId = conversacion.id;
  }

  const envio = await dispatchMessage(
    {
      organizationId: owner.organizationId,
      conversationId,
      intent: { kind: "text", text: body.data.text },
      actor: "human",
      expectedVersion: null,
      actorMembershipId: owner.membershipId,
    },
    container,
  );
  if (!envio.ok) return useCaseError(envio.error);

  const relay = await relayOutbox({ workerId: "local-cli", limit: 20 }, container);
  return NextResponse.json({
    envio: envio.value,
    relay: relay.ok ? relay.value : null,
  });
}
