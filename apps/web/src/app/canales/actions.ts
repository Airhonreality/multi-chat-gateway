"use server";

import { revalidatePath } from "next/cache";
import { adminGate, gateError } from "@/lib/secrets/admin";
import { isLiveContainer } from "@/lib/runtime";
import type { ActionState } from "@/app/setup/state";
import { checkChannelHealth, createBaileysGateway, createCloudApiChannel, rotateCredential, type ChannelContext, type ChannelDeps } from "./service";
import type { ChannelFormState, BaileysGatewayState } from "./state";

/*
 * Acciones de /canales. Cada una vuelve a comprobar la sesión con `admin:manage` (la página no basta).
 * Ningún resultado incluye valores de credenciales: solo mensajes, huellas y versiones de clave.
 */

function depsFrom(gate: Awaited<ReturnType<typeof adminGate>>): { deps: ChannelDeps; ctx: ChannelContext } | null {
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

export async function createBaileysGatewayAction(_prev: BaileysGatewayState, formData: FormData): Promise<BaileysGatewayState> {
  const gate = await adminGate();
  const ctx = depsFrom(gate);
  if (!ctx) return { ok: false, error: gateError(gate as Exclude<typeof gate, { kind: "ok" }>) };
  const result = await createBaileysGateway(ctx.deps, ctx.ctx, { displayName: String(formData.get("displayName") ?? "") });
  revalidatePath("/canales");
  if (!result.ok) return { ok: false, error: result.error, ...(result.fields ? { fields: result.fields } : {}), values: { displayName: String(formData.get("displayName") ?? "") } };
  const value = result.value;
  if (!value) return { ok: false, error: "No se pudo crear el gateway." };
  return {
    ok: true,
    detail: "Gateway Baileys dado de alta. Secreto compartido guardado cifrado como gateway.<id>.shared_secret; copia el valor abajo antes de continuar.",
    fingerprint: value.fingerprint,
    keyVersion: value.keyVersion,
    sharedSecret: value.sharedSecret,
    values: { displayName: String(formData.get("displayName") ?? "") },
  };
}

export async function createChannelAction(_prev: ChannelFormState, formData: FormData): Promise<ChannelFormState> {
  const gate = await adminGate();
  const ctx = depsFrom(gate);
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
  const ctx = depsFrom(gate);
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
  const ctx = depsFrom(gate);
  if (!ctx) return { ok: false, error: gateError(gate as Exclude<typeof gate, { kind: "ok" }>) };
  const channel = await ctx.deps.instance.findChannel(ctx.ctx.organizationId, String(formData.get("channelId") ?? ""));
  if (!channel) return { ok: false, error: "Canal no encontrado." };
  const result = await checkChannelHealth(ctx.deps, ctx.ctx, channel);
  revalidatePath("/canales");
  return result.ok ? { ok: true, detail: result.value?.detail } : { ok: false, error: result.error };
}
