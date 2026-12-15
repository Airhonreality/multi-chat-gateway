import { AgentRepository, FlowRepository, ToolSourceRepository } from "@agency/db";
import { CLAVE_FLUJO_ACTIVO } from "@agency/core";
import { leerFlujoActivo } from "@/lib/ai/flujos";
import type { AdminGate } from "@/lib/secrets/admin";
import type { AgentesDeps } from "./service";

/*
 * Compone las dependencias de /agentes con los mismos repositorios y el mismo flujo activo que usa
 * `pnpm agentes` (scripts/agentes/contexto.ts). Así la UI y la CLI no pueden divergir.
 */

type GateOk = Extract<AdminGate, { kind: "ok" }>;

export function depsDeGate(gate: GateOk): AgentesDeps {
  const { container, session } = gate;
  const db = container.client.db;
  const membershipId = session.membershipId;
  return {
    organizationId: session.organizationId,
    membershipId,
    agents: new AgentRepository(db),
    flows: new FlowRepository(db),
    tools: new ToolSourceRepository(db),
    motor: {
      activo: () => leerFlujoActivo(container.instance),
      activar: (slug) => container.instance.setSetting(CLAVE_FLUJO_ACTIVO, { slug }, membershipId),
      desactivar: () => container.instance.setSetting(CLAVE_FLUJO_ACTIVO, { slug: null }, membershipId),
    },
  };
}
