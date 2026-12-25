import type { Buffer } from "node:buffer";
import { randomBytes, randomUUID } from "node:crypto";
import type { SecretsAdminPort, SecretsPort } from "@agency/core";
import type { DeviceCodeRepository, GatewayRepository, InstanceRepository } from "@agency/db";
import {
  DEVICE_CODE_MAX_PENDING,
  DEVICE_CODE_TTL_MS,
  PAIRING_TTL_MS,
  buildPairingCommand,
  bloqueoDeAprobacion,
  deviceCodeStatusOf,
  encodePairingCode,
  hashDeviceCode,
  hashPairingToken,
  newDeviceCode,
  newPairingToken,
  normalizeDeviceCode,
  pairingTokenMatches,
  referenciaDispositivo,
  registrarFalloDeAprobacion,
  type ApprovalFailures,
  type PairingCodePayload,
  type PairingRecord,
  type PairingView,
  pairingViewOf,
} from "./pairing-code";
import { BAILEYS_CAPABILITIES } from "./service";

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

/** Genera un token nuevo (sustituye al anterior) y devuelve el código de emparejamiento y su caducidad. */
export async function issuePairingCode(
  deps: { instance: InstanceRepository },
  input: {
    appUrl: string;
    organizationId: string;
    membershipId: string | null;
    gatewayId: string;
    now: Date;
  },
): Promise<{ code: string; expiresAt: string }> {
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
  return { code: encodePairingCode(payload), expiresAt };
}

/** Genera un token nuevo y devuelve el comando listo para copiar (camino avanzado, sin lanzador). */
export async function issuePairingCommand(
  deps: { instance: InstanceRepository },
  input: {
    appUrl: string;
    organizationId: string;
    membershipId: string | null;
    gatewayId: string;
    now: Date;
    /** Carpeta del repositorio (MCG_REPO_DIR); null si la app no la conoce. */
    repoDir: string | null;
  },
): Promise<{ command: string; expiresAt: string }> {
  const issued = await issuePairingCode(deps, input);
  return { command: buildPairingCommand(issued.code, input.repoDir), expiresAt: issued.expiresAt };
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

/* ------------------------------------------------------------------------------------------------ */
/*  Alta por código de dispositivo (ADR-017)                                                         */
/* ------------------------------------------------------------------------------------------------ */

/** Clave de app_settings con los intentos fallidos de aprobación (instancia de un solo propietario). */
export const APPROVAL_FAILURES_KEY = "gateway.device.approval_failures";

export interface DeviceDeps {
  instance: InstanceRepository;
  deviceCodes: DeviceCodeRepository;
  gateways: GatewayRepository;
  /** Escritura del secreto compartido (cifrado en reposo con la clave maestra). Nunca devuelve el valor. */
  secretsAdmin: SecretsAdminPort;
  /** Lectura del secreto compartido, solo para entregarlo al gateway al recogerlo. */
  secretsRead: SecretsPort;
}

/**
 * Organización del propietario. El gateway no tiene sesión, así que el código pertenece a la organización
 * de la instancia (una sola por instalación). Null si la instalación aún no tiene propietario.
 */
export async function organizacionDeInstancia(instance: InstanceRepository): Promise<string | null> {
  const owner = await instance.ownerContext();
  return owner?.organizationId ?? null;
}

export type SolicitudDispositivo =
  | { ok: true; code: string; expiresAt: string }
  | { ok: false; reason: "no_owner" | "full" };

/**
 * Lo que pide el gateway sin credenciales (POST /api/gateway/device-codes). Genera el código, guarda solo su
 * hash y lo devuelve una vez: el gateway lo muestra en su salida. `random` se inyecta para las pruebas.
 */
export async function solicitarCodigoDispositivo(
  deps: Pick<DeviceDeps, "instance" | "deviceCodes">,
  input: { now: Date; random?: (n: number) => Buffer },
): Promise<SolicitudDispositivo> {
  const organizationId = await organizacionDeInstancia(deps.instance);
  if (organizationId === null) return { ok: false, reason: "no_owner" };
  const code = newDeviceCode(input.random);
  const expiresAt = new Date(input.now.getTime() + DEVICE_CODE_TTL_MS);
  const result = await deps.deviceCodes.insertIfCapacity({
    organizationId,
    id: randomUUID(),
    codeHash: hashDeviceCode(code),
    requestedAt: input.now,
    expiresAt,
    maxPending: DEVICE_CODE_MAX_PENDING,
  });
  if (result === "full") return { ok: false, reason: "full" };
  return { ok: true, code, expiresAt: expiresAt.toISOString() };
}

export type EstadoSondeoDispositivo =
  | { status: "not_found" }
  | { status: "pending"; expiresAt: string }
  | { status: "expired" }
  | { status: "used" }
  | { status: "retry" }
  | {
      status: "approved";
      gatewayId: string;
      organizationId: string;
      channelId: string;
      sharedSecret: string;
    };

/**
 * Sondeo del gateway (POST /api/gateway/device-codes/poll). Cuando el código está aprobado, entrega la
 * credencial una sola vez: se lee el secreto y después se marca como recogido. Si la lectura falla, no se
 * marca, y el gateway vuelve a sondear ("retry").
 */
export async function sondearCodigoDispositivo(
  deps: Pick<DeviceDeps, "instance" | "deviceCodes" | "secretsRead">,
  input: { code: string; now: Date },
): Promise<EstadoSondeoDispositivo> {
  const normalized = normalizeDeviceCode(input.code);
  const organizationId = await organizacionDeInstancia(deps.instance);
  if (normalized === null || organizationId === null) return { status: "not_found" };
  const row = await deps.deviceCodes.findByHash(organizationId, hashDeviceCode(normalized));
  if (row === null) return { status: "not_found" };

  const status = deviceCodeStatusOf(row, input.now);
  if (status === "pending") return { status, expiresAt: row.expiresAt.toISOString() };
  if (status === "expired" || status === "used") return { status };
  // Aprobado: markApproved escribe gateway y canal en la misma fila; si faltan, el sondeo reintenta.
  if (row.gatewayId === null || row.channelId === null) return { status: "retry" };

  let sharedSecret: string;
  try {
    sharedSecret = await deps.secretsRead.get({ organizationId, name: sharedSecretName(row.gatewayId) });
  } catch {
    return { status: "retry" };
  }
  const marked = await deps.deviceCodes.markConsumed(organizationId, row.id, input.now);
  if (!marked) return { status: "used" };
  return { status: "approved", gatewayId: row.gatewayId, organizationId, channelId: row.channelId, sharedSecret };
}

export interface DispositivoPendienteView {
  /** Referencia no secreta (REF-XXXXXXXX). El código en claro no se guarda: se lee en la terminal del gateway. */
  code: string;
  solicitadoAt: string;
  expiraAt: string;
}

/** Solicitudes pendientes y no caducadas de la organización de la sesión. */
export async function listarDispositivosPendientes(
  deps: Pick<DeviceDeps, "deviceCodes">,
  organizationId: string,
  now: Date,
): Promise<DispositivoPendienteView[]> {
  const rows = await deps.deviceCodes.listPending(organizationId, now);
  return rows.map((r) => ({
    code: referenciaDispositivo(r.id),
    solicitadoAt: r.requestedAt.toISOString(),
    expiraAt: r.expiresAt.toISOString(),
  }));
}

export type ResultadoAprobacion = { ok: true } | { ok: false; error: string };

/**
 * Aprobación desde /canales (operador con admin:manage). Valida el código (un solo uso, no caducado, con
 * límite de intentos fallidos), crea o reutiliza el gateway de la organización, guarda un secreto compartido
 * nuevo cifrado y marca el código como aprobado. El gateway lo recoge después por sondeo.
 *
 * Si la organización ya tiene gateway, se reutiliza y su secreto se rota: la configuración del gateway anterior
 * deja de valer y el nuevo se empareja con este código.
 */
export async function aprobarDispositivo(
  deps: DeviceDeps,
  input: { organizationId: string; membershipId: string | null; code: string; now: Date; displayName: string },
): Promise<ResultadoAprobacion> {
  const failures = await deps.instance.getSetting<ApprovalFailures>(APPROVAL_FAILURES_KEY);
  const bloqueo = bloqueoDeAprobacion(failures, input.now);
  if (bloqueo !== null) {
    return { ok: false, error: "Demasiados intentos fallidos. Espera unos minutos antes de volver a intentarlo." };
  }

  const normalized = normalizeDeviceCode(input.code);
  const row = normalized === null ? null : await deps.deviceCodes.findByHash(input.organizationId, hashDeviceCode(normalized));
  if (normalized === null || row === null || deviceCodeStatusOf(row, input.now) !== "pending") {
    await registrarFallo(deps, failures, input.now);
    return { ok: false, error: "Código no válido o caducado. Copia el código que muestra la terminal del gateway." };
  }

  const gatewayId = await gatewayParaAprobacion(deps, input.organizationId, input.displayName, input.membershipId);
  if (!gatewayId.ok) return gatewayId;
  const { gatewayId: id, channelId } = gatewayId;

  const secret = randomBytes(32).toString("base64url");
  await deps.secretsAdmin.put({ organizationId: input.organizationId, name: sharedSecretName(id) }, secret, {
    membershipId: input.membershipId,
  });
  const aprobado = await deps.deviceCodes.markApproved(input.organizationId, row.id, {
    gatewayId: id,
    channelId,
    membershipId: input.membershipId,
    now: input.now,
  });
  if (!aprobado) {
    await registrarFallo(deps, failures, input.now);
    return { ok: false, error: "Ese código ya no está disponible. Pide uno nuevo al gateway." };
  }

  await deps.instance.setSetting(APPROVAL_FAILURES_KEY, { count: 0, windowStartedAt: input.now.toISOString() }, input.membershipId);
  await deps.instance.addChannelHealthEvent(input.organizationId, channelId, "gateway.device_approved", { gatewayId: id }, input.membershipId);
  return { ok: true };
}

type GatewayParaAprobacion = { ok: true; gatewayId: string; channelId: string } | { ok: false; error: string };

/** Gateway de la organización para la aprobación: reutiliza el canal Baileys existente o crea uno nuevo. */
async function gatewayParaAprobacion(
  deps: DeviceDeps,
  organizationId: string,
  displayName: string,
  membershipId: string | null,
): Promise<GatewayParaAprobacion> {
  const existente = (await deps.instance.channelsOf(organizationId)).find((c) => c.provider === "baileys-gateway") ?? null;
  if (existente !== null) {
    const gateway = await deps.gateways.findByChannel(organizationId, existente.id);
    if (gateway === null) return { ok: false, error: "No se encontró el gateway de este canal." };
    return { ok: true, gatewayId: gateway.id, channelId: existente.id };
  }
  const gatewayId = randomUUID();
  const { channelId } = await deps.gateways.createBaileysGateway({
    organizationId,
    membershipId,
    gatewayId,
    displayName,
    capabilities: BAILEYS_CAPABILITIES,
    secretName: sharedSecretName(gatewayId),
  });
  return { ok: true, gatewayId, channelId };
}

async function registrarFallo(deps: Pick<DeviceDeps, "instance">, failures: ApprovalFailures | null, now: Date): Promise<void> {
  const nuevo = registrarFalloDeAprobacion(failures, now);
  await deps.instance.setSetting(APPROVAL_FAILURES_KEY, nuevo, null);
}
