import { Buffer } from "node:buffer";
import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { DeviceCodeRepository, GatewayRepository, InstanceRepository } from "@agency/db";
import {
  APPROVAL_MAX_FAILURES,
  APPROVAL_WINDOW_MS,
  DEVICE_CODE_ALPHABET,
  DEVICE_CODE_MAX_PENDING,
  DEVICE_CODE_TTL_MS,
  bloqueoDeAprobacion,
  deviceCodeStatusOf,
  hashDeviceCode,
  newDeviceCode,
  normalizeDeviceCode,
  referenciaDispositivo,
  registrarFalloDeAprobacion,
} from "./pairing-code";
import {
  APPROVAL_FAILURES_KEY,
  aprobarDispositivo,
  listarDispositivosPendientes,
  sondearCodigoDispositivo,
  solicitarCodigoDispositivo,
  type DeviceDeps,
} from "./pairing";

/*
 * Alta por código de dispositivo (ADR-017). Repositorios y secretos en memoria: se prueban las reglas
 * (formato, caducidad, un solo uso, límite de intentos, aislamiento por organización) y el ciclo completo
 * solicitar → aprobar → recoger. La persistencia SQL está en packages/db/test/device-code-repo.test.ts.
 */

const ORG = "11111111-1111-4111-8111-111111111111";
const OTRA_ORG = "22222222-2222-4222-8222-222222222222";
const MEMBER = "33333333-3333-4333-8333-333333333333";
const T0 = new Date("2026-12-17T10:00:00.000Z");

/** Bytes fijos para generar códigos predecibles en las pruebas. */
function bytesFijos(seed: number): (n: number) => Buffer {
  return (n) => Buffer.from(Array.from({ length: n }, (_, i) => (seed + i * 37) & 0xff));
}

interface FilaCodigo {
  id: string;
  organizationId: string;
  codeHash: string;
  requestedAt: Date;
  expiresAt: Date;
  approvedAt: Date | null;
  approvedByMembershipId: string | null;
  gatewayId: string | null;
  channelId: string | null;
  consumedAt: Date | null;
}

class FakeDeviceCodes {
  filas: FilaCodigo[] = [];

  async insertIfCapacity(input: {
    organizationId: string;
    id: string;
    codeHash: string;
    requestedAt: Date;
    expiresAt: Date;
    maxPending: number;
  }): Promise<"created" | "full"> {
    const pendientes = this.filas.filter(
      (f) => f.organizationId === input.organizationId && f.approvedAt === null && f.expiresAt > input.requestedAt,
    );
    if (pendientes.length >= input.maxPending) return "full";
    this.filas.push({
      id: input.id,
      organizationId: input.organizationId,
      codeHash: input.codeHash,
      requestedAt: input.requestedAt,
      expiresAt: input.expiresAt,
      approvedAt: null,
      approvedByMembershipId: null,
      gatewayId: null,
      channelId: null,
      consumedAt: null,
    });
    return "created";
  }

  async listPending(organizationId: string, now: Date) {
    return this.filas
      .filter((f) => f.organizationId === organizationId && f.approvedAt === null && f.expiresAt > now)
      .map((f) => ({ id: f.id, requestedAt: f.requestedAt, expiresAt: f.expiresAt }));
  }

  async findByHash(organizationId: string, codeHash: string) {
    return this.filas.find((f) => f.organizationId === organizationId && f.codeHash === codeHash) ?? null;
  }

  async markApproved(
    organizationId: string,
    id: string,
    input: { gatewayId: string; channelId: string; membershipId: string | null; now: Date },
  ): Promise<boolean> {
    const f = this.filas.find((x) => x.id === id && x.organizationId === organizationId);
    if (!f || f.approvedAt !== null || f.expiresAt <= input.now) return false;
    Object.assign(f, {
      approvedAt: input.now,
      approvedByMembershipId: input.membershipId,
      gatewayId: input.gatewayId,
      channelId: input.channelId,
    });
    return true;
  }

  async markConsumed(organizationId: string, id: string, now: Date): Promise<boolean> {
    const f = this.filas.find((x) => x.id === id && x.organizationId === organizationId);
    if (!f || f.approvedAt === null || f.consumedAt !== null) return false;
    f.consumedAt = now;
    return true;
  }
}

class FakeInstance {
  owner: { organizationId: string; membershipId: string } | null = { organizationId: ORG, membershipId: MEMBER };
  settings = new Map<string, unknown>();
  canales: Array<{ id: string; provider: string }> = [];
  eventos: string[] = [];

  async ownerContext() {
    return this.owner;
  }
  async getSetting<T>(key: string): Promise<T | null> {
    return (this.settings.has(key) ? this.settings.get(key) : null) as T | null;
  }
  async setSetting(key: string, value: unknown): Promise<void> {
    this.settings.set(key, value);
  }
  async channelsOf() {
    return this.canales.map((c) => ({ ...c, organizationId: ORG, displayName: "", externalAccountId: "", status: "", createdAt: T0 }));
  }
  async addChannelHealthEvent(_org: string, _channelId: string, kind: string): Promise<void> {
    this.eventos.push(kind);
  }
}

class FakeGateways {
  creados: Array<{ gatewayId: string; channelId: string; organizationId: string }> = [];

  async findByChannel(organizationId: string, channelId: string) {
    const c = this.creados.find((g) => g.channelId === channelId && g.organizationId === organizationId);
    return c ? { id: c.gatewayId } : null;
  }
  async createBaileysGateway(input: { organizationId: string; gatewayId: string }): Promise<{ channelId: string }> {
    const channelId = `ch-${input.gatewayId}`;
    this.creados.push({ gatewayId: input.gatewayId, channelId, organizationId: input.organizationId });
    return { channelId };
  }
}

/** Almacén de secretos: put reemplaza el valor (rotación) y get devuelve el último. */
class FakeSecrets {
  valores = new Map<string, string>();
  fallarLectura = false;
  async put(ref: { organizationId: string; name: string }, plaintext: string) {
    this.valores.set(`${ref.organizationId}|${ref.name}`, plaintext);
    return { replaced: true, fingerprint: "fp", keyVersion: 1 };
  }
  async get(ref: { organizationId: string; name: string }): Promise<string> {
    if (this.fallarLectura) throw new Error("lectura fallida");
    const v = this.valores.get(`${ref.organizationId}|${ref.name}`);
    if (v === undefined) throw new Error("Secreto no configurado");
    return v;
  }
}

function montar() {
  const deviceCodes = new FakeDeviceCodes();
  const instance = new FakeInstance();
  const gateways = new FakeGateways();
  const secrets = new FakeSecrets();
  const deps: DeviceDeps = {
    instance: instance as unknown as InstanceRepository,
    deviceCodes: deviceCodes as unknown as DeviceCodeRepository,
    gateways: gateways as unknown as GatewayRepository,
    secretsAdmin: secrets as unknown as DeviceDeps["secretsAdmin"],
    secretsRead: secrets,
  };
  return { deps, deviceCodes, instance, gateways, secrets };
}

async function pedir(deps: DeviceDeps, now = T0, seed = 7) {
  const r = await solicitarCodigoDispositivo(deps, { now, random: bytesFijos(seed) });
  if (!r.ok) throw new Error(`no se generó código: ${r.reason}`);
  return r;
}

function aprobar(deps: DeviceDeps, code: string, now = T0, organizationId = ORG) {
  return aprobarDispositivo(deps, { organizationId, membershipId: MEMBER, code, now, displayName: "WhatsApp" });
}

describe("código de dispositivo: generación y formato", () => {
  it("genera ABCD-EFGH con caracteres del alfabeto (sin 0, O, 1, I, L)", () => {
    const code = newDeviceCode(bytesFijos(3));
    expect(code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    for (const ambiguo of ["0", "O", "1", "I", "L"]) expect(DEVICE_CODE_ALPHABET).not.toContain(ambiguo);
    expect(DEVICE_CODE_ALPHABET).toHaveLength(31);
  });

  it("generación aleatoria real produce códigos distintos", () => {
    const codigos = new Set(Array.from({ length: 50 }, () => newDeviceCode(randomBytes)));
    expect(codigos.size).toBeGreaterThan(45);
  });

  it("normaliza minúsculas, espacios y guiones, y rechaza lo que no es un código", () => {
    expect(normalizeDeviceCode("abcd efgh")).toBe("ABCD-EFGH");
    expect(normalizeDeviceCode(" ABCD-EFGH ")).toBe("ABCD-EFGH");
    expect(normalizeDeviceCode("ABCDEFGH")).toBe("ABCD-EFGH");
    expect(normalizeDeviceCode("ABCD-EFG")).toBeNull();
    expect(normalizeDeviceCode("ABCD-EF0H")).toBeNull();
    expect(normalizeDeviceCode("")).toBeNull();
  });

  it("el hash es estable entre formatos y no es el código en claro", () => {
    const h = hashDeviceCode("ABCD-EFGH");
    expect(hashDeviceCode("abcdefgh")).toBe(h);
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(h).not.toContain("ABCD");
    expect(hashDeviceCode("ABCD-EFGJ")).not.toBe(h);
  });

  it("la referencia de la lista no es el código ni permite aprobarlo", () => {
    const ref = referenciaDispositivo("3f9a21c4-aaaa-bbbb-cccc-ddddeeeeffff");
    expect(ref).toBe("REF-3F9A21C4");
    expect(ref).not.toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  });
});

describe("código de dispositivo: caducidad y estado", () => {
  const row = { expiresAt: new Date(T0.getTime() + DEVICE_CODE_TTL_MS), approvedAt: null, consumedAt: null };

  it("pendiente antes de caducar, caducado después", () => {
    expect(deviceCodeStatusOf(row, T0)).toBe("pending");
    expect(deviceCodeStatusOf(row, new Date(T0.getTime() + DEVICE_CODE_TTL_MS))).toBe("expired");
  });

  it("aprobado y recogido tienen prioridad sobre la caducidad", () => {
    const later = new Date(T0.getTime() + 3 * DEVICE_CODE_TTL_MS);
    expect(deviceCodeStatusOf({ ...row, approvedAt: T0 }, later)).toBe("approved");
    expect(deviceCodeStatusOf({ ...row, approvedAt: T0, consumedAt: later }, later)).toBe("used");
  });

  it("caduca a los 10 minutos", () => {
    expect(DEVICE_CODE_TTL_MS).toBe(10 * 60 * 1000);
  });
});

describe("código de dispositivo: límite de intentos de aprobación", () => {
  it("bloquea tras el máximo de fallos y se libera al cerrar la ventana", () => {
    let f = null;
    for (let i = 0; i < APPROVAL_MAX_FAILURES; i++) {
      expect(bloqueoDeAprobacion(f, T0)).toBeNull();
      f = registrarFalloDeAprobacion(f, T0);
    }
    expect(bloqueoDeAprobacion(f, T0)).not.toBeNull();
    expect(bloqueoDeAprobacion(f, new Date(T0.getTime() + APPROVAL_WINDOW_MS))).toBeNull();
  });

  it("un fallo fuera de la ventana abre una ventana nueva con contador 1", () => {
    const viejo = { count: 4, windowStartedAt: T0.toISOString() };
    const nuevo = registrarFalloDeAprobacion(viejo, new Date(T0.getTime() + APPROVAL_WINDOW_MS + 1));
    expect(nuevo.count).toBe(1);
  });
});

describe("solicitar código (POST del gateway)", () => {
  it("sin propietario no genera nada", async () => {
    const { deps, instance } = montar();
    instance.owner = null;
    expect(await solicitarCodigoDispositivo(deps, { now: T0 })).toEqual({ ok: false, reason: "no_owner" });
  });

  it("devuelve el código una vez con caducidad de 10 minutos y guarda solo el hash", async () => {
    const { deps, deviceCodes } = montar();
    const r = await pedir(deps);
    expect(r.code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    expect(r.expiresAt).toBe(new Date(T0.getTime() + DEVICE_CODE_TTL_MS).toISOString());
    const fila = deviceCodes.filas[0]!;
    expect(fila.codeHash).toBe(hashDeviceCode(r.code));
    expect(JSON.stringify(deviceCodes.filas)).not.toContain(r.code.replace("-", ""));
  });

  it("rechaza nuevas solicitudes cuando hay demasiados pendientes", async () => {
    const { deps } = montar();
    for (let i = 0; i < DEVICE_CODE_MAX_PENDING; i++) await pedir(deps, T0, i + 1);
    expect(await solicitarCodigoDispositivo(deps, { now: T0, random: bytesFijos(99) })).toEqual({ ok: false, reason: "full" });
  });
});

describe("aprobación desde la web (operador)", () => {
  it("un código inválido o inexistente falla y cuenta como intento", async () => {
    const { deps, instance } = montar();
    await pedir(deps);
    const r = await aprobar(deps, "ZZZZ-ZZZZ");
    expect(r.ok).toBe(false);
    expect((instance.settings.get(APPROVAL_FAILURES_KEY) as { count: number }).count).toBe(1);
  });

  it("tras el máximo de fallos rechaza incluso un código correcto", async () => {
    const { deps } = montar();
    const { code } = await pedir(deps);
    for (let i = 0; i < APPROVAL_MAX_FAILURES; i++) await aprobar(deps, "ZZZZ-ZZZZ");
    const r = await aprobar(deps, code);
    expect(r).toEqual({ ok: false, error: expect.stringContaining("Demasiados intentos") });
  });

  it("un código caducado no se aprueba", async () => {
    const { deps } = montar();
    const { code } = await pedir(deps);
    const tarde = new Date(T0.getTime() + DEVICE_CODE_TTL_MS + 1);
    expect((await aprobar(deps, code, tarde)).ok).toBe(false);
  });

  it("un solo uso: el mismo código no se aprueba dos veces", async () => {
    const { deps } = montar();
    const { code } = await pedir(deps);
    expect(await aprobar(deps, code)).toEqual({ ok: true });
    expect((await aprobar(deps, code)).ok).toBe(false);
  });

  it("aprobar crea el gateway y guarda un secreto nuevo cifrado (no en claro en la fila)", async () => {
    const { deps, gateways, secrets, deviceCodes, instance } = montar();
    const { code } = await pedir(deps);
    await aprobar(deps, code);
    expect(gateways.creados).toHaveLength(1);
    const gwId = gateways.creados[0]!.gatewayId;
    const secreto = secrets.valores.get(`${ORG}|gateway.${gwId}.shared_secret`);
    expect(secreto).toBeTruthy();
    expect(JSON.stringify(deviceCodes.filas)).not.toContain(secreto!);
    expect(instance.eventos).toEqual(["gateway.device_approved"]);
  });

  it("con gateway existente lo reutiliza y rota su secreto", async () => {
    const { deps, gateways, secrets, instance } = montar();
    instance.canales = [{ id: "ch-existente", provider: "baileys-gateway" }];
    gateways.creados.push({ gatewayId: "gw-existente", channelId: "ch-existente", organizationId: ORG });
    secrets.valores.set(`${ORG}|gateway.gw-existente.shared_secret`, "viejo");
    const { code } = await pedir(deps);
    expect(await aprobar(deps, code)).toEqual({ ok: true });
    expect(gateways.creados).toHaveLength(1);
    expect(secrets.valores.get(`${ORG}|gateway.gw-existente.shared_secret`)).not.toBe("viejo");
  });

  it("un código de otra organización no se puede aprobar desde esta", async () => {
    const { deps } = montar();
    const { code } = await pedir(deps);
    const r = await aprobar(deps, code, T0, OTRA_ORG);
    expect(r.ok).toBe(false);
  });
});

describe("listado de pendientes", () => {
  it("solo pendientes y no caducados, con referencia en lugar del código", async () => {
    const { deps, deviceCodes } = montar();
    const { code } = await pedir(deps);
    const lista = await listarDispositivosPendientes(deps, ORG, T0);
    expect(lista).toHaveLength(1);
    expect(lista[0]).toEqual({
      code: expect.stringMatching(/^REF-[0-9A-F]{8}$/),
      solicitadoAt: T0.toISOString(),
      expiraAt: new Date(T0.getTime() + DEVICE_CODE_TTL_MS).toISOString(),
    });
    expect(JSON.stringify(lista)).not.toContain(code.replace("-", ""));
    expect(await listarDispositivosPendientes(deps, ORG, new Date(T0.getTime() + DEVICE_CODE_TTL_MS))).toEqual([]);
    expect(await listarDispositivosPendientes(deps, OTRA_ORG, T0)).toEqual([]);
    expect(deviceCodes.filas).toHaveLength(1);
  });
});

describe("ciclo del gateway: solicitar → aprobar → recoger", () => {
  it("el gateway recibe la credencial una sola vez, tras la aprobación", async () => {
    const { deps, secrets } = montar();
    const solicitud = await pedir(deps);

    const pendiente = await sondearCodigoDispositivo(deps, { code: solicitud.code, now: T0 });
    expect(pendiente.status).toBe("pending");

    expect((await aprobar(deps, solicitud.code, new Date(T0.getTime() + 60_000))).ok).toBe(true);

    const recogido = await sondearCodigoDispositivo(deps, { code: solicitud.code, now: new Date(T0.getTime() + 61_000) });
    expect(recogido.status).toBe("approved");
    if (recogido.status !== "approved") throw new Error("no aprobado");
    expect(recogido.organizationId).toBe(ORG);
    expect(recogido.sharedSecret).toBe(secrets.valores.get(`${ORG}|gateway.${recogido.gatewayId}.shared_secret`));

    const otra = await sondearCodigoDispositivo(deps, { code: solicitud.code, now: new Date(T0.getTime() + 62_000) });
    expect(otra.status).toBe("used");
  });

  it("si la lectura del secreto falla, responde retry y no marca como recogido", async () => {
    const { deps, secrets } = montar();
    const solicitud = await pedir(deps);
    await aprobar(deps, solicitud.code);
    secrets.fallarLectura = true;
    expect((await sondearCodigoDispositivo(deps, { code: solicitud.code, now: T0 })).status).toBe("retry");
    secrets.fallarLectura = false;
    expect((await sondearCodigoDispositivo(deps, { code: solicitud.code, now: T0 })).status).toBe("approved");
  });

  it("un código sin aprobar que caduca se reporta como expirado", async () => {
    const { deps } = montar();
    const solicitud = await pedir(deps);
    const tarde = new Date(T0.getTime() + DEVICE_CODE_TTL_MS + 1);
    expect((await sondearCodigoDispositivo(deps, { code: solicitud.code, now: tarde })).status).toBe("expired");
  });

  it("un código desconocido o mal formado responde not_found", async () => {
    const { deps } = montar();
    expect(await sondearCodigoDispositivo(deps, { code: "ABCD-EFGH", now: T0 })).toEqual({ status: "not_found" });
    expect(await sondearCodigoDispositivo(deps, { code: "no-es-codigo", now: T0 })).toEqual({ status: "not_found" });
  });
});
