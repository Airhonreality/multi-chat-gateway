import type * as http from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { createServer } from "../src/server";
import type { Gateway } from "../src/gateway";
import { Metricas } from "../src/metricas";
import { makeHarness } from "./helpers";

/*
 * A8 (ronda de estabilidad): sondas live/ready y métricas por el servidor de control.
 * ready exige socket abierto; las métricas exigen el token de control y no exponen contactos ni textos.
 */

const TOKEN = "t".repeat(40);

async function arrancar(conectado: boolean) {
  const h = makeHarness();
  const metricas = new Metricas();
  metricas.incrementar("envios.sent", 3);
  const gateway = {
    estadoOperativo: () => ({ conectado, pausadoPorWhatsApp: false, enviosHoy: 3, topeDiario: 300, contadores: metricas.instantanea() }),
  } as unknown as Gateway;
  const server: http.Server = createServer(gateway, { controlToken: TOKEN, qrToken: null, history: h.service });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  return { server, base: `http://127.0.0.1:${port}` };
}

describe("sondas y métricas del gateway", () => {
  let running: http.Server | null = null;
  afterEach(async () => {
    if (running) await new Promise((resolve) => running!.close(resolve));
    running = null;
  });

  it("live responde 200 siempre que el proceso responde", async () => {
    const { server, base } = await arrancar(false);
    running = server;
    const r = await fetch(`${base}/health/live`);
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ live: true });
  });

  it("ready responde 200 con socket abierto y 503 sin él", async () => {
    const abierto = await arrancar(true);
    running = abierto.server;
    expect((await fetch(`${abierto.base}/health/ready`)).status).toBe(200);
    await new Promise((resolve) => abierto.server.close(resolve));
    running = null;

    const cerrado = await arrancar(false);
    running = cerrado.server;
    const r = await fetch(`${cerrado.base}/health/ready`);
    expect(r.status).toBe(503);
    expect(await r.json()).toEqual({ ready: false, motivo: "socket_no_conectado" });
  });

  it("metrics exige el token de control", async () => {
    const { server, base } = await arrancar(true);
    running = server;
    expect((await fetch(`${base}/api/gateway/metrics`)).status).toBe(401);
    expect((await fetch(`${base}/api/gateway/metrics`, { headers: { authorization: "Bearer otro" } })).status).toBe(401);
    const ok = await fetch(`${base}/api/gateway/metrics`, { headers: { authorization: `Bearer ${TOKEN}` } });
    expect(ok.status).toBe(200);
    const cuerpo = await ok.json();
    expect(cuerpo).toMatchObject({ conectado: true, enviosHoy: 3, topeDiario: 300, contadores: { "envios.sent": 3 } });
  });

  it("Metricas suma y ordena los contadores", () => {
    const m = new Metricas();
    m.incrementar("b");
    m.incrementar("a", 2);
    m.incrementar("a");
    expect(m.valor("a")).toBe(3);
    expect(Object.keys(m.instantanea())).toEqual(["a", "b"]);
    expect(m.valor("inexistente")).toBe(0);
  });
});
