"use server";

import { revalidatePath } from "next/cache";
import { adminGate } from "@/lib/secrets/admin";
import { channelDepsFrom } from "@/app/canales/deps";
import { readSyncRecord, syncChannel } from "@/app/canales/sync";
import { anySyncStale, type SyncRecord } from "@/app/canales/sync-policy";
import type { SyncState } from "./state";

/*
 * Acciones de sincronización de /sources (1.2) y de la sincronización al abrir la app (1.3).
 * Todas exigen `admin:manage` (como /canales) y no devuelven valores de credenciales.
 */

export async function syncChannelAction(_prev: SyncState, formData: FormData): Promise<SyncState> {
  const gate = await adminGate();
  const ctx = channelDepsFrom(gate);
  if (!ctx) return { status: "error", reason: "generic" };
  const channel = await ctx.deps.instance.findChannel(ctx.ctx.organizationId, String(formData.get("channelId") ?? ""));
  if (!channel) return { status: "error", reason: "generic" };
  const record = await syncChannel(ctx.deps, ctx.ctx, channel, new Date());
  revalidatePath("/sources");
  revalidatePath("/canales");
  return toState(record);
}

export async function syncAllAction(_prev: SyncState): Promise<SyncState> {
  const gate = await adminGate();
  const ctx = channelDepsFrom(gate);
  if (!ctx) return { status: "error", reason: "generic" };
  const channels = await ctx.deps.instance.channelsOf(ctx.ctx.organizationId);
  if (channels.length === 0) return { status: "error", reason: "generic", ok: 0, total: 0 };
  let ok = 0;
  let last: SyncRecord | null = null;
  for (const channel of channels) {
    last = await syncChannel(ctx.deps, ctx.ctx, channel, new Date());
    if (last.ok) ok++;
  }
  revalidatePath("/sources");
  revalidatePath("/canales");
  const allOk = ok === channels.length;
  return { status: allOk ? "ok" : "error", reason: allOk ? null : "generic", ok, total: channels.length, at: last?.at };
}

/**
 * Sincronización al abrir la app (1.3). Solo actúa si algún canal no se ha sincronizado en los últimos
 * 15 minutos. Sin sesión de administración no hace nada y responde "skipped" sin error.
 */
export async function autoSyncIfStaleAction(): Promise<"skipped" | "fresh" | "ok" | "error"> {
  const gate = await adminGate();
  const ctx = channelDepsFrom(gate);
  if (!ctx) return "skipped";
  const channels = await ctx.deps.instance.channelsOf(ctx.ctx.organizationId);
  const records = await Promise.all(channels.map((c) => readSyncRecord(ctx.deps.instance, c.id)));
  const now = new Date();
  if (!anySyncStale(records, now)) return "fresh";
  let allOk = true;
  for (const channel of channels) {
    const record = await syncChannel(ctx.deps, ctx.ctx, channel, now);
    if (!record.ok) allOk = false;
  }
  revalidatePath("/sources");
  revalidatePath("/canales");
  return allOk ? "ok" : "error";
}

function toState(record: SyncRecord): SyncState {
  return record.ok ? { status: "ok", reason: null, at: record.at } : { status: "error", reason: record.reason, at: record.at };
}
