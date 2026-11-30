import { adminGate } from "@/lib/secrets/admin";

/** GET /api/gateway/health — comprobación ligera de salud del gateway Baileys de la organización.
 * Solo lectura: devuelve el estado y la antigüedad del último latido, sin valores de secretos.
 */
export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  const gate = await adminGate();
  if (gate.kind !== "ok") {
    let status = 503;
    if (gate.kind === "anonymous") status = 401;
    if (gate.kind === "forbidden") status = 403;
    return new Response(JSON.stringify({ error: gate.kind === "unavailable" ? gate.reason : "No autorizado." }), {
      status,
      headers: { "content-type": "application/json" },
    });
  }

  const channels = await gate.container.instance.channelsOf(gate.session.organizationId);
  const baileys = channels.find((c) => c.provider === "baileys-gateway");
  if (!baileys) {
    return new Response(JSON.stringify({ error: "No hay canal Baileys dado de alta." }), {
      status: 404,
      headers: { "content-type": "application/json" },
    });
  }

  const gateway = await gate.container.gateways.findByChannel(gate.session.organizationId, baileys.id);
  if (!gateway) {
    return new Response(JSON.stringify({ error: "Gateway no encontrado para este canal." }), {
      status: 404,
      headers: { "content-type": "application/json" },
    });
  }

  const now = new Date();
  const heartbeatAgeMs = gateway.lastHeartbeatAt ? now.getTime() - gateway.lastHeartbeatAt.getTime() : null;
  const STALE_MS = 5 * 60 * 1000;
  let status = gateway.status;
  if (status === "never_connected") status = "offline";
  if (status === "online" && (heartbeatAgeMs === null || heartbeatAgeMs > STALE_MS)) status = "degraded";

  return new Response(
    JSON.stringify({
      gatewayId: gateway.id,
      channelId: baileys.id,
      status,
      lastHeartbeatAt: gateway.lastHeartbeatAt?.toISOString() ?? null,
      heartbeatAgeSeconds: heartbeatAgeMs ? Math.round(heartbeatAgeMs / 1000) : null,
      version: gateway.version ?? null,
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}
