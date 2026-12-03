import type { SecretsPort } from "@agency/core";
import type { GatewayRepository, InstanceRepository } from "@agency/db";
import {
  PAIRING_TTL_MS,
  buildPairingCommand,
  encodePairingCode,
  hashPairingToken,
  newPairingToken,
  pairingTokenMatches,
  type PairingCodePayload,
  type PairingRecord,
  type PairingView,
  pairingViewOf,
} from "./pairing-code";

/*
 * Emparejamiento del gateway Baileys por comando único (D1). El operador ejecuta el comando en su
 * máquina; el gateway canjea el código en POST /api/gateway/pair y recibe su configuración. El token
 * es de un solo uso y caduca a los PAIRING_TTL_MS. Solo se guarda su hash.
 */

export interface PairingDeps {
  instance: InstanceRepository;
  gateways: GatewayRepository;
  secretsRead: SecretsPort;
}

export function pairingKey(gatewayId: string): string {
  return `gateway.${gatewayId}.pairing`;
}

export function sharedSecretName(gatewayId: string): string {
  return `gateway.${gatewayId}.shared_secret`;
}

/** Genera un token nuevo (sustituye al anterior) y devuelve el comando listo para copiar. */
export async function issuePairingCommand(
  deps: { instance: InstanceRepository },
  input: { appUrl: string; organizationId: string; membershipId: string | null; gatewayId: string; now: Date },
): Promise<{ command: string; expiresAt: string }> {
  const token = newPairingToken();
  const expiresAt = new Date(input.now.getTime() + PAIRING_TTL_MS).toISOString();
  const record: PairingRecord = {
    organizationId: input.organizationId,
    tokenHash: hashPairingToken(token),
    expiresAt,
    usedAt: null,
  };
  await deps.instance.setSetting(pairingKey(input.gatewayId), record, input.membershipId);
  const payload: Omit<PairingCodePayload, "v"> = { u: input.appUrl, o: input.organizationId, g: input.gatewayId, t: token };
  return { command: buildPairingCommand(encodePairingCode(payload)), expiresAt };
}

export async function readPairingView(
  instance: InstanceRepository,
  gatewayId: string,
  now: Date,
): Promise<PairingView> {
  const record = await instance.getSetting<PairingRecord>(pairingKey(gatewayId));
  return pairingViewOf(record, now);
}

export type ConsumeResult =
  | { ok: true; gatewayId: string; organizationId: string; channelId: string; sharedSecret: string }
  | { ok: false; reason: "invalid" | "expired" | "used" };

/**
 * Canje del código por la configuración del gateway. Comprueba el hash, la caducidad, que no se haya
 * usado y que el gateway pertenezca a la organización del código. Marca el token como usado antes de
 * leer el secreto compartido (de nivel 1, cifrado) y lo devuelve solo a esta llamada.
 */
export async function consumePairing(
  deps: PairingDeps,
  payload: PairingCodePayload,
  now: Date,
): Promise<ConsumeResult> {
  const record = await deps.instance.getSetting<PairingRecord>(pairingKey(payload.g));
  if (!record || record.organizationId !== payload.o || !pairingTokenMatches(payload.t, record.tokenHash)) {
    return { ok: false, reason: "invalid" };
  }
  if (record.usedAt !== null) return { ok: false, reason: "used" };
  if (now.getTime() >= Date.parse(record.expiresAt)) return { ok: false, reason: "expired" };

  const gateway = await deps.gateways.findById(payload.g);
  if (!gateway || gateway.organizationId !== payload.o || !gateway.channelId) return { ok: false, reason: "invalid" };

  await deps.instance.setSetting(pairingKey(payload.g), { ...record, usedAt: now.toISOString() }, null);
  let sharedSecret: string;
  try {
    sharedSecret = await deps.secretsRead.get({ organizationId: payload.o, name: sharedSecretName(payload.g) });
  } catch {
    return { ok: false, reason: "invalid" };
  }
  return { ok: true, gatewayId: payload.g, organizationId: payload.o, channelId: gateway.channelId, sharedSecret };
}
