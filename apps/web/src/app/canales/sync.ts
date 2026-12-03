import type { ChannelRow, InstanceRepository } from "@agency/db";
import { checkChannelHealth, type ChannelDeps, type ChannelContext } from "./service";
import { gatewayIsOnline, type SyncFailureReason, type SyncRecord } from "./sync-policy";

/*
 * Sincronización de un canal (1.2). Para WhatsApp Cloud API reutiliza la comprobación de salud
 * existente (prueba el token contra Meta). Para el gateway Baileys comprueba que esté online con latido
 * reciente: el gateway empuja mensajes en tiempo real, así que "sincronizar" es verificar el enlace.
 * El resultado (ok, fecha y código de motivo) se guarda en app_settings. No guarda valores.
 */

export function syncSettingKey(channelId: string): string {
  return `channel.${channelId}.last_sync`;
}

export async function readSyncRecord(instance: InstanceRepository, channelId: string): Promise<SyncRecord | null> {
  return instance.getSetting<SyncRecord>(syncSettingKey(channelId));
}

export async function syncChannel(
  deps: ChannelDeps,
  ctx: ChannelContext,
  channel: ChannelRow,
  now: Date,
): Promise<SyncRecord> {
  let reason: SyncFailureReason | null = null;

  if (channel.provider === "cloud-api") {
    const result = await checkChannelHealth(deps, ctx, channel);
    if (!result.ok) reason = "cloud_unreachable";
  } else if (channel.provider === "baileys-gateway") {
    const gateway = await deps.gateways.findByChannel(ctx.organizationId, channel.id);
    if (!gateway) reason = "gateway_missing";
    else if (gateway.lastHeartbeatAt === null) reason = "gateway_never_connected";
    else if (!gatewayIsOnline(gateway, now)) reason = "gateway_offline";
  }

  const record: SyncRecord = { ok: reason === null, at: now.toISOString(), reason };
  await deps.instance.setSetting(syncSettingKey(channel.id), record, ctx.membershipId);
  return record;
}
