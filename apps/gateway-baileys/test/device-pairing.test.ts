import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { logger } from "../src/logger";
import {
  DeviceCodeError,
  ensureDevicePaired,
  pollDeviceCode,
  requestDeviceCode,
  runDevicePairing,
} from "../src/device-pairing";
import { ensurePaired, readStoredConfig, storedConfigPath } from "../src/pairing";

/*
 * Alta por código de dispositivo (ADR-017) del lado del gateway. La app se simula con un fetch en memoria que
 * sigue el contrato real de las rutas (POST /api/gateway/device-codes y /poll). Se prueba el ciclo completo
 * solicitar → mostrar → aprobar → recoger, la caducidad, los reintentos y que el código no llega al logger.
 */

const APP = "https://app.test";
const SECRET = "secreto-de-prueba-0123456789abcdef";

interface FakeCode {
  code: string;
  expiresAt: string;
  polls: number;
  approved: boolean;
  picked: boolean;
  expired: boolean;
}

interface FakeAppOptions {
  /** Número de sondeos pendientes antes de aprobar (el operador aprueba "en la web"). */
  approveAfterPolls?: number;
  /** Los códigos de estas posiciones (0-based, en orden de solicitud) caducan sin aprobarse. */
  expireIndexes?: number[];
  /** Respuestas 429 antes de aceptar la primera solicitud. */
  throttleRequests?: number;
}

function fakeApp(opts: FakeAppOptions = {}) {
  const codes: FakeCode[] = [];
  let throttle = opts.throttleRequests ?? 0;
  const calls: string[] = [];

  const fetchImpl = (async (url: string, init?: RequestInit) => {
    const u = String(url);
    calls.push(u);
    if (u === `${APP}/api/gateway/device-codes`) {
      if (throttle > 0) {
        throttle -= 1;
        return new Response(JSON.stringify({ code: "TOO_MANY" }), { status: 429 });
      }
      const idx = codes.length;
      const code = `AB${String(idx).padStart(2, "0")}-CDEF`;
      codes.push({
        code,
        expiresAt: new Date(Date.now() + 600_000).toISOString(),
        polls: 0,
        approved: false,
        picked: false,
        expired: (opts.expireIndexes ?? []).includes(idx),
      });
      return new Response(JSON.stringify({ code, expiresAt: codes[idx]!.expiresAt }), { status: 200 });
    }
    if (u === `${APP}/api/gateway/device-codes/poll`) {
      const body = JSON.parse(String(init?.body)) as { code: string };
      const c = codes.find((x) => x.code === body.code);
      if (!c) return new Response(JSON.stringify({ status: "not_found" }), { status: 404 });
      if (c.picked) return new Response(JSON.stringify({ status: "used" }), { status: 200 });
      if (c.approved) {
        c.picked = true;
        return new Response(
          JSON.stringify({ status: "approved", gatewayId: "gw-dev", organizationId: "org-dev", channelId: "ch-dev", sharedSecret: SECRET }),
          { status: 200 },
        );
      }
      if (c.expired) return new Response(JSON.stringify({ status: "expired" }), { status: 200 });
      c.polls += 1;
      if (opts.approveAfterPolls !== undefined && c.polls >= opts.approveAfterPolls) c.approved = true;
      return new Response(JSON.stringify({ status: "pending", expiresAt: c.expiresAt }), { status: 200 });
    }
    return new Response("no existe", { status: 404 });
  }) as typeof fetch;

  return { fetchImpl, codes, calls };
}

let dir: string;
let printed: string[];
let logged: string[];

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "gw-device-"));
  printed = [];
  logged = [];
  // Ningún registro puede contener el código: se capturan las llamadas del logger para comprobarlo.
  for (const level of ["info", "warn", "error", "debug"] as const) {
    vi.spyOn(logger, level).mockImplementation(((...args: unknown[]) => {
      logged.push(JSON.stringify(args));
    }) as never);
  }
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

const sinEspera = async () => {};

describe("alta por código de dispositivo: ciclo completo", () => {
  it("solicita, muestra el código, sondea, recoge la credencial y la guarda cifrada con 0600", async () => {
    const app = fakeApp({ approveAfterPolls: 2 });
    const stored = await runDevicePairing({
      appUrl: APP,
      dataDir: dir,
      fetchImpl: app.fetchImpl,
      sleep: sinEspera,
      intervalMs: 0,
      printCode: ({ code }) => printed.push(code),
    });

    expect(printed).toEqual([app.codes[0]!.code]);
    expect(stored).toMatchObject({ appUrl: APP, gatewayId: "gw-dev", organizationId: "org-dev", channelId: "ch-dev", sharedSecret: SECRET });
    expect(Buffer.from(stored.encryptionKey, "base64")).toHaveLength(32);

    const guardada = readStoredConfig(dir);
    expect(guardada?.sharedSecret).toBe(SECRET);
    expect((fs.statSync(storedConfigPath(dir)).mode & 0o777).toString(8)).toBe("600");
    expect(fs.readFileSync(storedConfigPath(dir), "utf8")).not.toContain(SECRET);
  });

  it("tras guardar, el arranque ya no pide código: ensureDevicePaired devuelve none y no llama a la app", async () => {
    const app = fakeApp({ approveAfterPolls: 1 });
    await runDevicePairing({ appUrl: APP, dataDir: dir, fetchImpl: app.fetchImpl, sleep: sinEspera, intervalMs: 0, printCode: () => {} });
    const llamadasAntes = app.calls.length;
    expect(await ensureDevicePaired({ APP_URL: APP }, dir, { fetchImpl: app.fetchImpl })).toBe("none");
    expect(app.calls.length).toBe(llamadasAntes);
    expect(await ensurePaired({ APP_URL: APP }, dir)).toBe("stored");
  });

  it("el código nunca pasa por el logger", async () => {
    const app = fakeApp({ approveAfterPolls: 1 });
    await runDevicePairing({ appUrl: APP, dataDir: dir, fetchImpl: app.fetchImpl, sleep: sinEspera, intervalMs: 0, printCode: () => {} });
    const codigo = app.codes[0]!.code;
    expect(logged.join("\n")).not.toContain(codigo);
    expect(logged.join("\n")).not.toContain(codigo.replace("-", ""));
    expect(logged.join("\n")).not.toContain(SECRET);
  });

  it("un código que caduca sin aprobarse da paso a uno nuevo", async () => {
    const app = fakeApp({ expireIndexes: [0], approveAfterPolls: 1 });
    const stored = await runDevicePairing({
      appUrl: APP,
      dataDir: dir,
      fetchImpl: app.fetchImpl,
      sleep: sinEspera,
      intervalMs: 0,
      printCode: ({ code }) => printed.push(code),
    });
    expect(printed).toEqual([app.codes[0]!.code, app.codes[1]!.code]);
    expect(stored.sharedSecret).toBe(SECRET);
  });

  it("espera tras un 429 y vuelve a pedir el código", async () => {
    const app = fakeApp({ approveAfterPolls: 1, throttleRequests: 1 });
    const esperas: number[] = [];
    await runDevicePairing({
      appUrl: APP,
      dataDir: dir,
      fetchImpl: app.fetchImpl,
      sleep: async (ms) => {
        esperas.push(ms);
      },
      intervalMs: 0,
      printCode: ({ code }) => printed.push(code),
    });
    expect(esperas[0]).toBeGreaterThan(0);
    expect(printed).toHaveLength(1);
  });

  it("un fallo de red al sondear se reintenta sin abandonar el alta", async () => {
    const app = fakeApp({ approveAfterPolls: 1 });
    let fallos = 1;
    const fetchFlaky = (async (url: string, init?: RequestInit) => {
      if (String(url).endsWith("/poll") && fallos > 0) {
        fallos -= 1;
        throw new Error("red caída");
      }
      return app.fetchImpl(url, init);
    }) as typeof fetch;
    const stored = await runDevicePairing({
      appUrl: APP,
      dataDir: dir,
      fetchImpl: fetchFlaky,
      sleep: sinEspera,
      intervalMs: 0,
      printCode: () => {},
    });
    expect(stored.sharedSecret).toBe(SECRET);
  });
});

describe("cliente HTTP del alta", () => {
  it("requestDeviceCode lanza DeviceCodeError con el estado si el servidor rechaza", async () => {
    const fetchImpl = (async () => new Response("{}", { status: 503 })) as typeof fetch;
    await expect(requestDeviceCode(APP, fetchImpl)).rejects.toBeInstanceOf(DeviceCodeError);
  });

  it("pollDeviceCode devuelve not_found en 404 y pending con la caducidad", async () => {
    const app = fakeApp({});
    const { code } = await requestDeviceCode(APP, app.fetchImpl);
    expect(await pollDeviceCode(APP, code, app.fetchImpl)).toMatchObject({ status: "pending" });
    expect(await pollDeviceCode(APP, "ZZZZ-ZZZZ", app.fetchImpl)).toEqual({ status: "not_found" });
  });

  it("pollDeviceCode rechaza una credencial incompleta", async () => {
    const fetchImpl = (async () => new Response(JSON.stringify({ status: "approved", gatewayId: "x" }), { status: 200 })) as typeof fetch;
    await expect(pollDeviceCode(APP, "ABCD-EFGH", fetchImpl)).rejects.toThrow(/credencial/);
  });
});

describe("arranque: cuándo se usa el alta por dispositivo", () => {
  it("con código legado o variables de configuración no hace nada", async () => {
    const fetchImpl = (() => {
      throw new Error("no debe llamar a la app");
    }) as unknown as typeof fetch;
    expect(await ensureDevicePaired({ APP_URL: APP, GATEWAY_PAIRING_CODE: "x" }, dir, { fetchImpl })).toBe("none");
    expect(await ensureDevicePaired({ APP_URL: APP, GATEWAY_ID: "gw" }, dir, { fetchImpl })).toBe("none");
  });

  it("GATEWAY_DEVICE_PAIRING=false lo desactiva", async () => {
    expect(await ensureDevicePaired({ APP_URL: APP, GATEWAY_DEVICE_PAIRING: "false" }, dir)).toBe("none");
  });

  it("sin APP_URL falla con un mensaje accionable", async () => {
    await expect(ensureDevicePaired({}, dir)).rejects.toThrow(/APP_URL/);
  });
});
