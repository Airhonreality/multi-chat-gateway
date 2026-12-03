import type * as http from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { createServer, tokensMatch } from "../src/server";
import type { Gateway } from "../src/gateway";
import { makeHarness } from "./helpers";

const TOKEN = "t".repeat(40);

async function start(controlToken: string | null) {
  const h = makeHarness();
  const gateway = { qr: "QR-DE-PRUEBA" } as unknown as Gateway;
  const server: http.Server = createServer(gateway, { controlToken, history: h.service });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  return { server, base: `http://127.0.0.1:${port}`, h };
}

describe("servidor de control", () => {
  let running: http.Server | null = null;
  afterEach(async () => {
    if (running) await new Promise((resolve) => running!.close(resolve));
    running = null;
  });

  it("GET /health responde sin autenticación", async () => {
    const { server, base } = await start(TOKEN);
    running = server;
    const response = await fetch(`${base}/health`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
  });

  it("sin GATEWAY_CONTROL_TOKEN las rutas de control devuelven 503", async () => {
    const { server, base } = await start(null);
    running = server;
    const status = await fetch(`${base}/api/gateway/history/status`, { headers: { authorization: `Bearer ${TOKEN}` } });
    expect(status.status).toBe(503);
    const control = await fetch(`${base}/api/gateway/history/control`, {
      method: "POST",
      headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
      body: JSON.stringify({ action: "pause" }),
    });
    expect(control.status).toBe(503);
  });

  it("status exige Bearer correcto: sin cabecera o con otro token → 401", async () => {
    const { server, base } = await start(TOKEN);
    running = server;
    expect((await fetch(`${base}/api/gateway/history/status`)).status).toBe(401);
    expect((await fetch(`${base}/api/gateway/history/status`, { headers: { authorization: `Bearer ${"x".repeat(40)}` } })).status).toBe(401);
    expect((await fetch(`${base}/api/gateway/history/status`, { headers: { authorization: TOKEN } })).status).toBe(401);
  });

  it("status con token correcto devuelve el progreso y la pausa", async () => {
    const { server, base } = await start(TOKEN);
    running = server;
    const response = await fetch(`${base}/api/gateway/history/status`, { headers: { authorization: `Bearer ${TOKEN}` } });
    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ state: "pending", paused: false, auto: false, queueDead: 0 });
    expect(typeof body.updatedAt).toBe("string");
  });

  it("control: pausa y reanudación con token; comando inválido → 400", async () => {
    const { server, base, h } = await start(TOKEN);
    running = server;
    const headers = { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" };

    const paused = await fetch(`${base}/api/gateway/history/control`, { method: "POST", headers, body: JSON.stringify({ action: "pause" }) });
    expect(paused.status).toBe(200);
    expect(h.service.status()).toMatchObject({ paused: true, auto: false });

    const resumed = await fetch(`${base}/api/gateway/history/control`, { method: "POST", headers, body: JSON.stringify({ action: "resume" }) });
    expect(resumed.status).toBe(200);
    expect(h.service.status().paused).toBe(false);

    const invalid = await fetch(`${base}/api/gateway/history/control`, { method: "POST", headers, body: JSON.stringify({ action: "borrar_todo" }) });
    expect(invalid.status).toBe(400);
    const notJson = await fetch(`${base}/api/gateway/history/control`, { method: "POST", headers, body: "{no es json" });
    expect(notJson.status).toBe(400);
  });

  it("control sin token en la petición → 401 y no cambia la pausa", async () => {
    const { server, base, h } = await start(TOKEN);
    running = server;
    const response = await fetch(`${base}/api/gateway/history/control`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "pause" }),
    });
    expect(response.status).toBe(401);
    expect(h.service.status().paused).toBe(false);
  });

  it("qr sigue igual que antes", async () => {
    const { server, base } = await start(TOKEN);
    running = server;
    expect(await (await fetch(`${base}/api/gateway/qr`)).json()).toEqual({ qr: "QR-DE-PRUEBA" });
  });

  it("comparación de tokens en tiempo constante: acepta igualdad exacta y rechaza prefijos o longitudes distintas", () => {
    expect(tokensMatch(TOKEN, TOKEN)).toBe(true);
    expect(tokensMatch(TOKEN, TOKEN.slice(0, 20))).toBe(false);
    expect(tokensMatch(TOKEN, `${TOKEN}x`)).toBe(false);
    expect(tokensMatch(TOKEN, "")).toBe(false);
  });
});
