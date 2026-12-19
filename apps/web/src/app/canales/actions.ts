"use server";

import { revalidatePath } from "next/cache";
import { adminGate, gateError, type AdminGate } from "@/lib/secrets/admin";
import type { ActionState } from "@/app/setup/state";
import { checkChannelHealth, createBaileysGateway, createCloudApiChannel, rotateCredential, type ChannelContext, type ChannelDeps } from "./service";
import { issuePairingCode, issuePairingCommand, aprobarDispositivo, listarDispositivosPendientes, type DeviceDeps, type DispositivoPendienteView } from "./pairing";
import { rutaRepoDesdeEntorno } from "./pairing-code";
import { channelDepsFrom } from "./deps";
import { gatewayIsOnline } from "./sync-policy";
import { estadoParaArranque, hayConfiguracionGuardada, lanzarGateway, pararGatewayOrdenado } from "./gateway-proceso";
import { dataDirDeGateway } from "./gateway-arranque";
import { borrarMarcaParadaManual, escribirMarcaParadaManual, puedeArrancarseAutomaticamente } from "./parada-manual";
import { detenerWhatsApp, reiniciarWhatsApp, type DepsControlGateway, type ResultadoControl } from "./gateway-control";
import { servicioGatewayInstalado, systemctlUsuario } from "./gateway-servicio";
import { strings } from "@/lib/strings";
import type { ChannelFormState, BaileysGatewayState, ConnectGatewayState, ControlGatewayState, DeviceApprovalState } from "./state";
import { isLiveContainer } from "@/lib/runtime";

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
    repoDir: rutaRepoDesdeEntorno(process.env),
  });
  return { ok: true, ...issued };
}

/**
 * "Conectar WhatsApp": crea el canal y el gateway si faltan, y arranca el gateway desde la app (el
 * operador no pega nada). Si ya hay un gateway vivo, lo reutiliza y no genera código nuevo. El código de
 * emparejamiento va solo al entorno del proceso hijo (ver gateway-proceso.ts).
 */
export async function connectGatewayAction(_prev: ConnectGatewayState, formData: FormData): Promise<ConnectGatewayState> {
  const gate = await adminGate();
  const ctx = channelDepsFrom(gate);
  if (!ctx) return { ok: false, error: gateError(gate as Exclude<typeof gate, { kind: "ok" }>) };
  const repoDir = rutaRepoDesdeEntorno(process.env);
  if (repoDir === null) return { ok: false, error: strings.canales.baileys.wizard.connectNoLauncher };
  const appUrl = process.env.APP_URL?.trim().replace(/\/$/, "") ?? "";
  if (appUrl.length === 0) return { ok: false, error: strings.canales.baileys.wizard.connectFailed };

  // Acción manual y explícita: quita la marca de parada que dejó `multichatgateway.sh --stop` (ver parada-manual.ts).
  await borrarMarcaParadaManual(process.env.MCG_STATE_DIR ?? "");

  const organizationId = ctx.ctx.organizationId;
  let gatewayId: string;
  let enLinea = false;
  const channel = (await ctx.deps.instance.channelsOf(organizationId)).find((c) => c.provider === "baileys-gateway") ?? null;
  if (channel) {
    const gateway = await ctx.deps.gateways.findByChannel(organizationId, channel.id);
    if (!gateway) return { ok: false, error: strings.canales.baileys.wizard.connectFailed };
    gatewayId = gateway.id;
    enLinea = gatewayIsOnline(gateway, new Date());
  } else {
    const created = await createBaileysGateway(ctx.deps, ctx.ctx, { displayName: strings.canales.baileys.wizard.defaultName });
    if (!created.ok || !created.value) return { ok: false, error: created.error ?? strings.canales.baileys.wizard.connectFailed };
    gatewayId = created.value.gatewayId;
  }

  // Conectar nunca mata un gateway vivo (puede estar a medio escanear). Solo "Volver a arrancar" lo reemplaza.
  const forzar = formData.get("forzar") === "1";
  const decision = await estadoParaArranque(gatewayId, enLinea, forzar);
  if (decision.accion === "reutilizar") {
    revalidatePath("/canales");
    return { ok: true, arrancando: true };
  }
  if (decision.detenerPid !== null) {
    // Volver a arrancar (o un gateway de otro canal): la parada va por el script, no con una señal a mano.
    const parada = await pararGatewayOrdenado(repoDir, forzar ? "volver a arrancar" : "conectar");
    if (!parada.ok) return { ok: false, error: parada.error };
  }

  const issued = await issuePairingCode(ctx.deps, {
    appUrl,
    organizationId,
    membershipId: ctx.ctx.membershipId,
    gatewayId,
    now: new Date(),
  });
  const started = await lanzarGateway({ repoDir, appUrl, gatewayId, codigo: issued.code });
  revalidatePath("/canales");
  if (!started.ok) return { ok: false, error: started.error };
  return { ok: true, arrancando: true };
}

/*
 * Arranque automático al abrir /canales (legacy: la tarjeta ya no la llama; el servicio del gateway arranca solo): si hay un canal con configuración guardada y ningún gateway vivo,
 * arranca el gateway sin código (el gateway usa su configuración guardada). Nunca mata un proceso vivo ni
 * pide un código nuevo: si no puede, la pantalla sigue ofreciendo "Conectar WhatsApp".
 */
const arranqueAutomatico: { promesa: Promise<ConnectGatewayState> | null } = { promesa: null };

export async function arranqueAutomaticoGatewayAction(): Promise<ConnectGatewayState> {
  if (arranqueAutomatico.promesa !== null) return arranqueAutomatico.promesa;
  arranqueAutomatico.promesa = arrancarSiHaySesionGuardada().finally(() => {
    arranqueAutomatico.promesa = null;
  });
  return arranqueAutomatico.promesa;
}

async function arrancarSiHaySesionGuardada(): Promise<ConnectGatewayState> {
  const gate = await adminGate();
  const ctx = channelDepsFrom(gate);
  if (!ctx) return { ok: false };
  const repoDir = rutaRepoDesdeEntorno(process.env);
  const appUrl = process.env.APP_URL?.trim().replace(/\/$/, "") ?? "";
  if (repoDir === null || appUrl.length === 0) return { ok: true, arrancando: false };
  // El usuario paró el gateway a mano con el lanzador (--stop): no se arranca hasta que pulse "Conectar WhatsApp".
  if (!(await puedeArrancarseAutomaticamente(process.env.MCG_STATE_DIR ?? ""))) return { ok: true, arrancando: false };
  const channel = (await ctx.deps.instance.channelsOf(ctx.ctx.organizationId)).find((c) => c.provider === "baileys-gateway") ?? null;
  if (!channel) return { ok: true, arrancando: false };
  const gateway = await ctx.deps.gateways.findByChannel(ctx.ctx.organizationId, channel.id);
  if (!gateway) return { ok: true, arrancando: false };

  const decision = await estadoParaArranque(gateway.id, gatewayIsOnline(gateway, new Date()));
  if (decision.accion === "reutilizar") return { ok: true, arrancando: true };
  if (decision.detenerPid !== null) return { ok: true, arrancando: false };
  const dataDir = dataDirDeGateway(repoDir, process.env.MCG_GATEWAY_DATA_DIR?.trim() || undefined);
  if (!(await hayConfiguracionGuardada(dataDir))) return { ok: true, arrancando: false };

  const started = await lanzarGateway({ repoDir, appUrl, gatewayId: gateway.id, codigo: "" });
  revalidatePath("/canales");
  return started.ok ? { ok: true, arrancando: true } : { ok: false, error: started.error };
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

/*
 * "Reiniciar WhatsApp" y "Detener WhatsApp" (pantalla de Canales, menú de control del gateway). Van detrás de
 * adminGate igual que "Conectar". La parada es ordenada (SIGTERM al grupo del gateway, sin kill a mano) y queda
 * en la salida de la app con origen "boton". Ningún resultado incluye el código de emparejamiento.
 */
async function controlDeGateway(
  accion: "reiniciar" | "detener",
  ejecutar: (deps: DepsControlGateway) => Promise<ResultadoControl>,
): Promise<ControlGatewayState> {
  const gate = await adminGate();
  const ctx = channelDepsFrom(gate);
  if (!ctx) return { ok: false, accion, error: gateError(gate as Exclude<typeof gate, { kind: "ok" }>) };
  // Con el servicio instalado por el instalador (ADR-017), el servicio es el dueño del proceso: se controla con
  // systemd y la app no lanza nada. Sin servicio, se conserva el camino antiguo (lanzador de este equipo).
  if (await servicioGatewayInstalado()) {
    const resultadoServicio = accion === "reiniciar" ? await systemctlUsuario("restart") : await systemctlUsuario("stop");
    revalidatePath("/canales");
    return resultadoServicio.ok ? { ok: true, accion } : { ok: false, accion, error: resultadoServicio.error };
  }
  const stateDir = process.env.MCG_STATE_DIR ?? "";
  const repoDir = rutaRepoDesdeEntorno(process.env);
  const appUrl = process.env.APP_URL?.trim().replace(/\/$/, "") ?? "";
  if (repoDir === null || appUrl.length === 0) {
    return { ok: false, accion, error: "falta el lanzador de este ordenador (MCG_REPO_DIR o APP_URL)." };
  }
  const channel = (await ctx.deps.instance.channelsOf(ctx.ctx.organizationId)).find((c) => c.provider === "baileys-gateway") ?? null;
  const gateway = channel ? await ctx.deps.gateways.findByChannel(ctx.ctx.organizationId, channel.id) : null;
  const dataDir = dataDirDeGateway(repoDir, process.env.MCG_GATEWAY_DATA_DIR?.trim() || undefined);
  const deps: DepsControlGateway = {
    hayGateway: async () => gateway !== null,
    hayConfiguracionGuardada: () => hayConfiguracionGuardada(dataDir),
    parar: async (motivo) => {
      const parada = await pararGatewayOrdenado(repoDir, motivo);
      return parada.ok ? { ok: true } : { ok: false, error: parada.error };
    },
    escribirMarca: async (motivo) => {
      if (stateDir.length > 0) await escribirMarcaParadaManual(stateDir, { fecha: new Date().toISOString(), origen: "boton", motivo });
    },
    borrarMarca: async () => borrarMarcaParadaManual(stateDir),
    arrancar: async () => {
      if (gateway === null) return { ok: false, error: "no hay gateway para este canal." };
      const started = await lanzarGateway({ repoDir, appUrl, gatewayId: gateway.id, codigo: "" });
      return started.ok ? { ok: true } : { ok: false, error: started.error };
    },
  };
  const resultado = await ejecutar(deps);
  revalidatePath("/canales");
  if (!resultado.ok) return { ok: false, accion, error: resultado.error };
  return { ok: true, accion };
}

export async function reiniciarWhatsAppAction(_prev: ControlGatewayState, _formData: FormData): Promise<ControlGatewayState> {
  return controlDeGateway("reiniciar", (deps) => reiniciarWhatsApp(deps));
}

export async function detenerWhatsAppAction(_prev: ControlGatewayState, _formData: FormData): Promise<ControlGatewayState> {
  return controlDeGateway("detener", (deps) => detenerWhatsApp(deps));
}

/*
 * Alta por código de dispositivo (ADR-017). El operador ve las solicitudes pendientes de la organización y
 * aprueba el código que muestra la terminal del gateway. La lista no incluye el código (solo se guarda su
 * hash): muestra una referencia y la hora de la solicitud.
 */

function dispositivosDepsFrom(gate: AdminGate): DeviceDeps | null {
  if (gate.kind !== "ok" || !isLiveContainer(gate.container)) return null;
  return {
    instance: gate.container.instance,
    deviceCodes: gate.container.deviceCodes,
    gateways: gate.container.gateways,
    secretsAdmin: gate.secrets,
    secretsRead: gate.container.secretsPort,
  };
}

export async function listarDispositivosPendientesAction(): Promise<
  { ok: true; dispositivos: DispositivoPendienteView[] } | { ok: false; error: string }
> {
  const gate = await adminGate();
  const deps = dispositivosDepsFrom(gate);
  if (!deps || gate.kind !== "ok") return { ok: false, error: gateError(gate as Exclude<typeof gate, { kind: "ok" }>) };
  const dispositivos = await listarDispositivosPendientes(deps, gate.session.organizationId, new Date());
  return { ok: true, dispositivos };
}

export async function aprobarDispositivoAction(_prev: DeviceApprovalState, formData: FormData): Promise<DeviceApprovalState> {
  const gate = await adminGate();
  const deps = dispositivosDepsFrom(gate);
  if (!deps || gate.kind !== "ok") return { ok: false, error: gateError(gate as Exclude<typeof gate, { kind: "ok" }>) };
  const result = await aprobarDispositivo(deps, {
    organizationId: gate.session.organizationId,
    membershipId: gate.session.membershipId,
    code: String(formData.get("code") ?? ""),
    now: new Date(),
    displayName: strings.canales.baileys.wizard.defaultName,
  });
  revalidatePath("/canales");
  return result;
}
