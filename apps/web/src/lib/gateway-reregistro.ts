import type { SecretsAdminPort } from "@agency/core";
import type { GatewayRepository } from "@agency/db";

/*
 * Re-registro de un gateway Baileys con su identidad ya existente (gatewayId + secreto compartido de
 * gateway.json), sin código QR ni emparejamiento. Usa el mismo repositorio y el mismo almacén de secretos
 * que el emparejamiento de canales (createBaileysGateway + secretsAdmin.put), y lo pensamos para desarrollo:
 * tras borrar la base, el gateway no tiene fila en `gateways` y el webhook responde 401.
 *
 * La firma del gateway se verifica con `gateway.<gatewayId>.shared_secret` de la organización del registro,
 * así que la función guarda ese mismo valor. El secreto nunca se devuelve ni se registra.
 */

export interface ReregistroGatewayDeps {
  gateways: Pick<GatewayRepository, "findById" | "createBaileysGateway">;
  secretsAdmin: Pick<SecretsAdminPort, "put">;
}

export interface ReregistroGatewayInput {
  organizationId: string;
  membershipId: string | null;
  gatewayId: string;
  sharedSecret: string;
  displayName: string;
}

export type ReregistroGatewayResult =
  | { ok: true; creado: boolean; channelId: string }
  | { ok: false; error: string };

export function nombreSecretoGateway(gatewayId: string): string {
  return `gateway.${gatewayId}.shared_secret`;
}

/**
 * Deja el gateway registrado en la base indicada. Idempotente: si la fila ya existe en la misma organización,
 * reescribe el secreto con el mismo valor y no crea canal nuevo. Si existe en otra organización, rechaza.
 */
export async function reregistrarGatewayDesarrollo(
  deps: ReregistroGatewayDeps,
  input: ReregistroGatewayInput,
): Promise<ReregistroGatewayResult> {
  const secretName = nombreSecretoGateway(input.gatewayId);
  const existente = await deps.gateways.findById(input.gatewayId);
  if (existente && existente.organizationId !== input.organizationId) {
    return { ok: false, error: "El gateway ya está registrado en otra organización. No se modifica." };
  }

  await deps.secretsAdmin.put(
    { organizationId: input.organizationId, name: secretName },
    input.sharedSecret,
    { membershipId: input.membershipId },
  );

  if (existente) {
    if (existente.channelId === null) {
      return { ok: false, error: "El gateway existe sin canal asociado. Revisa la fila antes de re-registrar." };
    }
    return { ok: true, creado: false, channelId: existente.channelId };
  }

  const { channelId } = await deps.gateways.createBaileysGateway({
    organizationId: input.organizationId,
    membershipId: input.membershipId,
    gatewayId: input.gatewayId,
    displayName: input.displayName,
    capabilities: { text: true },
    secretName,
  });
  return { ok: true, creado: true, channelId };
}
