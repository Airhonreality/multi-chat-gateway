"use server";

import { revalidatePath } from "next/cache";
import { adminGate, gateError } from "@/lib/secrets/admin";
import type { ActionState } from "@/app/setup/state";
import { checkChannelHealth, createBaileysGateway, createCloudApiChannel, rotateCredential, type ChannelContext, type ChannelDeps } from "./service";
import { issuePairingCommand } from "./pairing";
import { channelDepsFrom } from "./deps";
import type { ChannelFormState, BaileysGatewayState } from "./state";

/*
 * Acciones de /canales. Cada una vuelve a comprobar la sesión con `admin:manage` (la página no basta).
 * Ningún resultado incluye valores de credenciales: solo mensajes, huellas y versiones de clave.
 */

export async function createBaileysGatewayAction(_prev: BaileysGatewayState, formData: FormData): Promise<BaileysGatewayState> {
  const gate = await adminGate();
  const ctx = channelDepsFrom(gate);
  if (!ctx) return { ok: false, error: gateError(gate as Exclude<typeof gate, { kind: "ok" }>) };
  const displayName = String(formData.get("displayName") ?? "");
  const result = await createBaileysGateway(ctx.deps, ctx.ctx, { displayName });
  revalidatePath("/canales");
  if (!result.ok) return { ok: false, error: result.error, ...(result.fields ? { fields: result.fields } : {}), values: { displayName } };
  if (!result.value) return { ok: false, error: "No se pudo crear el gateway." };
  const issued = await issueCommand(ctx, result.value.gatewayId);
  if (!issued.ok) return { ok: false, error: issued.error, values: { displayName } };
  return { ok: true, detail: "Gateway creado. Ejecuta el comando en tu máquina.", command: issued.command, expiresAt: issued.expiresAt };
}

/** Genera un comando nuevo para el gateway de un canal (token nuevo; invalida el anterior). */
export async function regeneratePairingAction(_prev: BaileysGatewayState, formData: FormData): Promise<BaileysGatewayState> {
  const gate = await adminGate();
  const ctx = channelDepsFrom(gate);
  if (!ctx) return { ok: false, error: gateError(gate as Exclude<typeof gate, { kind: "ok" }>) };
  const channel = await ctx.deps.instance.findChannel(ctx.ctx.organizationId, String(formData.get("channelId") ?? ""));
  if (!channel || channel.provider !== "baileys-gateway") return { ok: false, error: "Canal no encontrado." };
  const gateway = await ctx.deps.gateways.findByChannel(ctx.ctx.organizationId, channel.id);
  if (!gateway) return { ok: false, error: "Gateway no encontrado para este canal." };
  const issued = await issueCommand(ctx, gateway.id);
  revalidatePath("/canales");
  if (!issued.ok) return { ok: false, error: issued.error };
  return { ok: true, detail: "Comando nuevo generado. El anterior ya no sirve.", command: issued.command, expiresAt: issued.expiresAt };
}

/** APP_URL del entorno: el comando de emparejamiento la lleva para que el gateway sepa dónde canjear el código. */
async function issueCommand(
  ctx: { deps: ChannelDeps; ctx: ChannelContext },
  gatewayId: string,
): Promise<{ ok: true; command: string; expiresAt: string } | { ok: false; error: string }> {
  const appUrl = process.env.APP_URL;
  if (!appUrl) return { ok: false, error: "Falta APP_URL en el entorno: no se puede generar el comando." };
  const issued = await issuePairingCommand(ctx.deps, {
    appUrl: appUrl.replace(/\/$/, ""),
    organizationId: ctx.ctx.organizationId,
    membershipId: ctx.ctx.membershipId,
    gatewayId,
    now: new Date(),
  });
  return { ok: true, ...issued };
}

export async function createChannelAction(_prev: ChannelFormState, formData: FormData): Promise<ChannelFormState> {
  const gate = await adminGate();
  const ctx = channelDepsFrom(gate);
  if (!ctx) return { ok: false, error: gateError(gate as Exclude<typeof gate, { kind: "ok" }>) };
  const values = {
    displayName: String(formData.get("displayName") ?? ""),
    phoneNumberId: String(formData.get("phoneNumberId") ?? ""),
  };
  const result = await createCloudApiChannel(ctx.deps, ctx.ctx, {
    displayName: values.displayName,
    phoneNumberId: values.phoneNumberId,
    accessToken: String(formData.get("accessToken") ?? ""),
    appSecret: String(formData.get("appSecret") ?? ""),
    verifyToken: String(formData.get("verifyToken") ?? ""),
  });
  revalidatePath("/canales");
  if (!result.ok) return { ok: false, error: result.error, ...(result.fields ? { fields: result.fields } : {}), values };
  return { ok: true, detail: "Canal creado. Las credenciales se guardaron cifradas." };
}

export async function rotateCredentialAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const gate = await adminGate();
  const ctx = channelDepsFrom(gate);
  if (!ctx) return { ok: false, error: gateError(gate as Exclude<typeof gate, { kind: "ok" }>) };
  const channelId = String(formData.get("channelId") ?? "");
  const channel = await ctx.deps.instance.findChannel(ctx.ctx.organizationId, channelId);
  if (!channel) return { ok: false, error: "Canal no encontrado." };
  const intent = formData.get("intent") === "save" ? "save" : "probe";
  const result = await rotateCredential(ctx.deps, ctx.ctx, channel, {
    name: String(formData.get("name") ?? ""),
    value: String(formData.get("value") ?? ""),
    intent,
  });
  revalidatePath("/canales");
  if (!result.ok) return { ok: false, error: result.error };
  return {
    ok: true,
    detail: result.value?.detail,
    ...(result.value?.fingerprint ? { fingerprint: result.value.fingerprint } : {}),
    ...(result.value?.replaced !== undefined ? { replaced: result.value.replaced } : {}),
  };
}

export async function channelHealthAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const gate = await adminGate();
  const ctx = channelDepsFrom(gate);
  if (!ctx) return { ok: false, error: gateError(gate as Exclude<typeof gate, { kind: "ok" }>) };
  const channel = await ctx.deps.instance.findChannel(ctx.ctx.organizationId, String(formData.get("channelId") ?? ""));
  if (!channel) return { ok: false, error: "Canal no encontrado." };
  const result = await checkChannelHealth(ctx.deps, ctx.ctx, channel);
  revalidatePath("/canales");
  return result.ok ? { ok: true, detail: result.value?.detail } : { ok: false, error: result.error };
}
