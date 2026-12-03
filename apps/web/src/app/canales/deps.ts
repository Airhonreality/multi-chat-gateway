import { isLiveContainer } from "@/lib/runtime";
import type { AdminGate } from "@/lib/secrets/admin";
import type { ChannelContext, ChannelDeps } from "./service";

/** Dependencias de canales a partir del acceso de administración. Null si no hay contenedor live. */
export function channelDepsFrom(gate: AdminGate): { deps: ChannelDeps; ctx: ChannelContext } | null {
  if (gate.kind !== "ok") return null;
  if (!isLiveContainer(gate.container)) return null;
  return {
    deps: {
      instance: gate.container.instance,
      gateways: gate.container.gateways,
      secrets: gate.secrets,
      secretsRead: gate.container.secretsPort,
      probes: gate.probes,
    },
    ctx: { organizationId: gate.session.organizationId, membershipId: gate.session.membershipId },
  };
}
