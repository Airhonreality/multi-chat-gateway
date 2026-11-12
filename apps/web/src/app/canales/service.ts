import { z } from "zod";
import { randomUUID, randomBytes } from "node:crypto";
import type { SecretsAdminPort, SecretsPort } from "@agency/core";
import type { ChannelRow, GatewayRepository, InstanceRepository } from "@agency/db";
import { CLOUD_API_CAPABILITIES } from "@agency/channel-cloud-api";
import { SECRET_DEFINITIONS, type SecretName } from "@/lib/secrets/catalog";
import type { ProbeResult, SecretProbes } from "@/lib/secrets/probes";

/*
 * Canales (docs/05, F2 ítem 6): alta de WhatsApp Cloud API, estado y salud, rotación de credenciales.
 * Las credenciales son secretos de nivel 1 (docs/06, sección 2.2). El valor entra, se prueba y se
 * cifra; no vuelve a salir. Los eventos de salud y rotación llevan nombre y huella, nunca el valor.
 *
 * Una instancia tiene un único canal cloud-api en esta ola (los nombres de secreto son únicos por
 * organización). Baileys aparece en la pantalla como canal local pendiente.
 */

export interface ChannelDeps {
  instance: InstanceRepository;
  gateways: GatewayRepository;
  secrets: SecretsAdminPort;
  secretsRead: SecretsPort;
  probes: SecretProbes;
}

export interface ChannelContext {
  organizationId: string;
  membershipId: string | null;
}

export const CHANNEL_CREDENTIALS = [
  "channel.cloud_api.access_token",
  "channel.cloud_api.app_secret",
  "channel.cloud_api.verify_token",
] as const satisfies readonly SecretName[];

export type CredentialName = (typeof CHANNEL_CREDENTIALS)[number];

export const CHANNEL_STATUS_LABEL: Record<string, string> = {
  connecting: "Conectando",
  active: "Activo",
  degraded: "Degradado",
  disconnected: "Desconectado",
  disabled: "Deshabilitado",
};

export const CloudApiInput = z.object({
  displayName: z.string().trim().min(2, "Pon un nombre al canal.").max(80),
  phoneNumberId: z.string().trim().regex(/^\d{5,20}$/, "El identificador de número son solo dígitos (phone_number_id de Meta)."),
  accessToken: z.string().trim().min(1, "Falta el token de acceso.").max(512),
  appSecret: z.string().trim().min(1, "Falta el App Secret.").max(128),
  verifyToken: z.string().trim().min(1, "Falta el verify token.").max(128),
});

/** Capacidades del canal Baileys (ola 2: solo texto de salida). */
export const BAILEYS_CAPABILITIES = { text: true } as const satisfies object;

export const BaileysGatewayInput = z.object({
  displayName: z.string().trim().min(2, "Pon un nombre al gateway.").max(80),
});

export interface BaileysGatewayResult {
  channelId: string;
  gatewayId: string;
  secretName: string;
  fingerprint: string;
  keyVersion: number;
  /** Valor del secreto compartido en texto plano. Solo se devuelve una vez, tras la creación. */
  sharedSecret: string;
}

/**
 * Alta del gateway Baileys local: genera el id del gateway y un secreto compartido de alta entropía,
 * guarda el secreto cifrado como `gateway.<id>.shared_secret` y crea canal + gateway en una sola
 * transacción (gateway-repo.createBaileysGateway). El valor del secreto nunca vuelve a la UI.
 */
export async function createBaileysGateway(
  deps: ChannelDeps,
  ctx: ChannelContext,
  raw: unknown,
): Promise<ChannelStepResult<BaileysGatewayResult>> {
  const parsed = BaileysGatewayInput.safeParse(raw);
  if (!parsed.success) return { ok: false, error: "Revisa los datos marcados.", fields: firstIssues(parsed.error) };
  const input = parsed.data;

  const existing = (await deps.instance.channelsOf(ctx.organizationId)).find((c) => c.provider === "baileys-gateway");
  if (existing) return { ok: false, error: "Ya existe un gateway Baileys en esta instancia." };

  const gatewayId = randomUUID();
  const sharedSecret = randomBytes(32).toString("base64url");
  const secretName = `gateway.${gatewayId}.shared_secret`;
  const put = await deps.secrets.put({ organizationId: ctx.organizationId, name: secretName }, sharedSecret, { membershipId: ctx.membershipId });

  const { channelId } = await deps.gateways.createBaileysGateway({
    organizationId: ctx.organizationId,
    membershipId: ctx.membershipId,
    gatewayId,
    displayName: input.displayName,
    capabilities: BAILEYS_CAPABILITIES,
    secretName,
  });
  await deps.instance.addChannelHealthEvent(
    ctx.organizationId,
    channelId,
    "gateway.created",
    { gatewayId, provider: "baileys-gateway" },
    ctx.membershipId,
  );
  return { ok: true, value: { channelId, gatewayId, secretName, fingerprint: put.fingerprint, keyVersion: put.keyVersion, sharedSecret } };
}

export interface ChannelStepResult<T = Record<string, never>> {
  ok: boolean;
  value?: T;
  error?: string;
  fields?: Record<string, string>;
}

function firstIssues(error: z.ZodError): Record<string, string> {
  const out: Record<string, string> = {};
  for (const issue of error.issues) out[String(issue.path[0] ?? "form")] ??= issue.message;
  return out;
}

/** Alta del canal: prueba las tres credenciales antes de escribir nada, después guarda y crea el canal. */
export async function createCloudApiChannel(
  deps: ChannelDeps,
  ctx: ChannelContext,
  raw: unknown,
): Promise<ChannelStepResult<{ channelId: string }>> {
  const parsed = CloudApiInput.safeParse(raw);
  if (!parsed.success) return { ok: false, error: "Revisa los datos marcados.", fields: firstIssues(parsed.error) };
  const input = parsed.data;
  const existing = (await deps.instance.channelsOf(ctx.organizationId)).find((c) => c.provider === "cloud-api");
  if (existing) return { ok: false, error: "Ya existe un canal WhatsApp Cloud API en esta instancia. Usa la rotación de credenciales." };

  const values: Record<CredentialName, string> = {
    "channel.cloud_api.access_token": input.accessToken,
    "channel.cloud_api.app_secret": input.appSecret,
    "channel.cloud_api.verify_token": input.verifyToken,
  };
  const fields: Record<string, string> = {};
  const probes: Record<string, ProbeResult> = {};
  for (const name of CHANNEL_CREDENTIALS) {
    const result = await deps.probes.check({ name, value: values[name], channelExternalId: input.phoneNumberId });
    probes[name] = result;
    if (!result.ok) fields[fieldFor(name)] = result.reason;
  }
  if (Object.keys(fields).length > 0) return { ok: false, error: "Alguna credencial no se pudo comprobar.", fields };

  for (const name of CHANNEL_CREDENTIALS) {
    await deps.secrets.put({ organizationId: ctx.organizationId, name }, values[name], { membershipId: ctx.membershipId });
  }
  const channelId = await deps.instance.createChannel(
    {
      organizationId: ctx.organizationId,
      provider: "cloud-api",
      displayName: input.displayName,
      externalAccountId: input.phoneNumberId,
      capabilities: CLOUD_API_CAPABILITIES,
      status: "active",
    },
    ctx.membershipId,
  );
  await deps.instance.addChannelHealthEvent(
    ctx.organizationId,
    channelId,
    "credentials_set",
    { credentials: [...CHANNEL_CREDENTIALS], accessToken: probes["channel.cloud_api.access_token"]?.ok ?? false },
    ctx.membershipId,
  );
  return { ok: true, value: { channelId } };
}

function fieldFor(name: CredentialName): string {
  return name === "channel.cloud_api.access_token" ? "accessToken" : name === "channel.cloud_api.app_secret" ? "appSecret" : "verifyToken";
}

export type RotateIntent = "probe" | "save";

/**
 * Rotación: prueba la credencial nueva contra el canal y, si pasa, la reemplaza (la anterior queda
 * revocada en la misma transacción). Con `probe` solo prueba. Un rechazo queda en la salud del canal.
 */
export async function rotateCredential(
  deps: ChannelDeps,
  ctx: ChannelContext,
  channel: ChannelRow,
  input: { name: string; value: string; intent: RotateIntent },
): Promise<ChannelStepResult<{ detail: string; fingerprint?: string; replaced?: boolean }>> {
  if (!(CHANNEL_CREDENTIALS as readonly string[]).includes(input.name)) return { ok: false, error: "Credencial desconocida." };
  const name = input.name as CredentialName;
  const value = input.value.trim();
  if (value.length === 0) return { ok: false, error: "Escribe el valor nuevo." };
  if (value.length > SECRET_DEFINITIONS[name].maxLength) return { ok: false, error: "El valor es demasiado largo." };

  const probe = await deps.probes.check({ name, value, channelExternalId: channel.externalAccountId });
  if (!probe.ok) {
    await deps.instance.addChannelHealthEvent(
      ctx.organizationId,
      channel.id,
      "credential_rejected",
      { name, reason: probe.reason },
      ctx.membershipId,
    );
    return { ok: false, error: probe.reason };
  }
  if (input.intent === "probe") return { ok: true, value: { detail: probe.detail } };

  const put = await deps.secrets.put({ organizationId: ctx.organizationId, name }, value, { membershipId: ctx.membershipId });
  await deps.instance.addChannelHealthEvent(
    ctx.organizationId,
    channel.id,
    "credential_rotated",
    { name, keyVersion: put.keyVersion, fingerprint: put.fingerprint, replaced: put.replaced },
    ctx.membershipId,
  );
  return { ok: true, value: { detail: probe.detail, fingerprint: put.fingerprint, replaced: put.replaced } };
}

/**
 * Comprobación de salud: lee el token guardado (solo en el servidor), lo prueba contra el número y
 * fija el estado del canal (active o degraded). El resultado se registra en los eventos del canal.
 */
export async function checkChannelHealth(
  deps: ChannelDeps,
  ctx: ChannelContext,
  channel: ChannelRow,
): Promise<ChannelStepResult<{ status: string; detail: string }>> {
  let token: string;
  try {
    token = await deps.secretsRead.get({ organizationId: ctx.organizationId, name: "channel.cloud_api.access_token" });
  } catch {
    await deps.instance.setChannelStatus(ctx.organizationId, channel.id, "degraded");
    await deps.instance.addChannelHealthEvent(ctx.organizationId, channel.id, "health_check", { ok: false, reason: "Sin token guardado." }, ctx.membershipId);
    return { ok: false, error: "No hay token de acceso guardado." };
  }
  const probe = await deps.probes.check({ name: "channel.cloud_api.access_token", value: token, channelExternalId: channel.externalAccountId });
  const status = probe.ok ? "active" : "degraded";
  await deps.instance.setChannelStatus(ctx.organizationId, channel.id, status);
  await deps.instance.addChannelHealthEvent(
    ctx.organizationId,
    channel.id,
    "health_check",
    probe.ok ? { ok: true } : { ok: false, reason: probe.reason },
    ctx.membershipId,
  );
  return probe.ok
    ? { ok: true, value: { status, detail: probe.detail } }
    : { ok: false, error: probe.reason };
}
