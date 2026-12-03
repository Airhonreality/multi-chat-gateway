import { describe, expect, it } from "vitest";
import { AUTO_SYNC_STALE_MS, anySyncStale, gatewayIsOnline, isSyncStale, minutesSince } from "./sync-policy";
import { wizardStepOf } from "./wizard-step";

const now = new Date("2026-12-02T12:00:00.000Z");

describe("política de sincronización", () => {
  it("una sincronización de hace más del umbral está caducada", () => {
    const old = new Date(now.getTime() - AUTO_SYNC_STALE_MS - 1000).toISOString();
    const recent = new Date(now.getTime() - 60_000).toISOString();
    expect(isSyncStale({ at: old }, now)).toBe(true);
    expect(isSyncStale({ at: recent }, now)).toBe(false);
    expect(isSyncStale(null, now)).toBe(true);
    expect(isSyncStale({ at: "no-es-fecha" }, now)).toBe(true);
  });

  it("basta un canal caducado para sincronizar al abrir", () => {
    const fresh = { at: new Date(now.getTime() - 1000).toISOString() };
    expect(anySyncStale([fresh], now)).toBe(false);
    expect(anySyncStale([fresh, null], now)).toBe(true);
  });

  it("un gateway solo cuenta como disponible con latido reciente", () => {
    expect(gatewayIsOnline({ status: "online", lastHeartbeatAt: new Date(now.getTime() - 30_000) }, now)).toBe(true);
    expect(gatewayIsOnline({ status: "online", lastHeartbeatAt: new Date(now.getTime() - 10 * 60_000) }, now)).toBe(false);
    expect(gatewayIsOnline({ status: "offline", lastHeartbeatAt: new Date(now.getTime() - 1000) }, now)).toBe(false);
    expect(gatewayIsOnline({ status: "online", lastHeartbeatAt: null }, now)).toBe(false);
  });

  it("calcula minutos transcurridos sin negativos", () => {
    expect(minutesSince(new Date(now.getTime() - 16 * 60_000).toISOString(), now)).toBe(16);
    expect(minutesSince(new Date(now.getTime() + 60_000).toISOString(), now)).toBe(0);
  });
});

describe("paso del asistente", () => {
  it("sin canal o sin latido, el paso es conectar", () => {
    expect(wizardStepOf({ hasChannel: false, hasHeartbeat: false, online: false })).toBe("connect");
    expect(wizardStepOf({ hasChannel: true, hasHeartbeat: false, online: false })).toBe("connect");
  });

  it("con latido y sin conexión, escanear; conectado, listo", () => {
    expect(wizardStepOf({ hasChannel: true, hasHeartbeat: true, online: false })).toBe("scan");
    expect(wizardStepOf({ hasChannel: true, hasHeartbeat: true, online: true })).toBe("done");
  });
});
