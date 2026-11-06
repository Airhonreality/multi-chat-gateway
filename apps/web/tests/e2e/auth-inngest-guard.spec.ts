import { expect, test } from "@playwright/test";
import { NextRequest } from "next/server";
import { createHmac } from "node:crypto";
import path from "node:path";
import { E2E_SERVERS } from "./helpers";
import {
  canonicalJson,
  guardInngestRequest,
  verifyInngestSignature,
  type InngestGuardEnv,
} from "../../src/lib/auth/inngest-guard";

/* E12 · hallazgo B: /api/inngest solo acepta peticiones firmadas en live.
   La firma de referencia es la del propio SDK de Inngest (helpers/net.cjs de la versión instalada),
   así que la prueba comprueba compatibilidad real y no solo la implementación propia. */

const LIVE = E2E_SERVERS.live;
const KEY = "signkey-prod-0123456789abcdef0123456789abcdef";
const LIVE_ENV: InngestGuardEnv = { DATA_MODE: "live", NODE_ENV: "production", INNGEST_SIGNING_KEY: KEY };
const MOCK_ENV: InngestGuardEnv = { DATA_MODE: "mock", NODE_ENV: "development" };

const sdkNetPath = path.join(path.dirname(require.resolve("inngest")), "helpers", "net.cjs");
const sdk = require(sdkNetPath) as {
  signDataWithKey: (data: unknown, key: string, ts: string, logger: unknown) => Promise<string>;
};
const silentLogger = { debug() {}, info() {}, warn() {}, error() {} };

async function sdkHeader(body: unknown, key: string, tsSeconds = Math.round(Date.now() / 1000)): Promise<string> {
  const ts = String(tsSeconds);
  const s = await sdk.signDataWithKey(body, key, ts, silentLogger);
  return `t=${ts}&s=${s}`;
}

function jsonRequest(method: "POST" | "PUT", body: unknown, headers: Record<string, string> = {}): NextRequest {
  return new NextRequest("http://localhost:3009/api/inngest", {
    method,
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

test.describe("E12 · guarda de /api/inngest (lógica)", () => {
  test("canonicalJson ordena claves de forma recursiva y coincide con el SDK", async () => {
    const body = { b: 1, a: { d: [3, { y: "ñ", x: null }], c: true }, "é": "z" };
    expect(canonicalJson(body)).toBe('{"a":{"c":true,"d":[3,{"x":null,"y":"ñ"}]},"b":1,"é":"z"}');
    const ts = String(Math.round(Date.now() / 1000));
    const expected = await sdk.signDataWithKey(body, KEY, ts, silentLogger);
    const mine = createHmac("sha256", KEY.replace(/^signkey-[\w]+-/, "")).update(canonicalJson(body)).update(ts).digest("hex");
    expect(mine).toBe(expected);
  });

  test("firma del SDK sobre POST con cuerpo: aceptada; la misma firma con otro cuerpo: rechazada", async () => {
    const body = { event: { name: "inbound.received", data: { n: 1 } } };
    const header = await sdkHeader(body, KEY);
    const now = Date.now();
    expect(verifyInngestSignature({ header, method: "POST", rawBody: JSON.stringify(body), signingKey: KEY, nowMs: now })).toBe(true);
    expect(
      verifyInngestSignature({ header, method: "POST", rawBody: JSON.stringify({ event: { name: "otro" } }), signingKey: KEY, nowMs: now }),
    ).toBe(false);
  });

  test("firma del SDK sobre GET (datos vacíos): aceptada", async () => {
    const header = await sdkHeader("", KEY);
    expect(verifyInngestSignature({ header, method: "GET", rawBody: "", signingKey: KEY, nowMs: Date.now() })).toBe(true);
  });

  test("clave distinta, marca caducada, cabecera mal formada o ausente: rechazadas", async () => {
    const body = { a: 1 };
    const now = Date.now();
    const header = await sdkHeader(body, KEY);
    const raw = JSON.stringify(body);
    const other = "signkey-prod-ffffffffffffffffffffffffffffffff";
    expect(verifyInngestSignature({ header, method: "POST", rawBody: raw, signingKey: other, nowMs: now })).toBe(false);
    const old = await sdkHeader(body, KEY, Math.round(now / 1000) - 600);
    expect(verifyInngestSignature({ header: old, method: "POST", rawBody: raw, signingKey: KEY, nowMs: now })).toBe(false);
    expect(verifyInngestSignature({ header: "t=abc&s=xyz", method: "POST", rawBody: raw, signingKey: KEY, nowMs: now })).toBe(false);
    expect(verifyInngestSignature({ header: null, method: "POST", rawBody: raw, signingKey: KEY, nowMs: now })).toBe(false);
    expect(verifyInngestSignature({ header, method: "POST", rawBody: raw, signingKey: "", nowMs: now })).toBe(false);
  });

  test("live sin INNGEST_SIGNING_KEY: 401 aunque la petición venga firmada", async () => {
    let called = false;
    const res = await guardInngestRequest(
      jsonRequest("POST", { a: 1 }),
      { DATA_MODE: "live", NODE_ENV: "production" },
      async () => {
        called = true;
        return new Response("ok");
      },
      undefined,
    );
    expect(res.status).toBe(401);
    expect(called).toBe(false);
  });

  test("live: petición sin firma no llega al manejador del SDK", async () => {
    let called = false;
    const res = await guardInngestRequest(
      jsonRequest("POST", { a: 1 }),
      LIVE_ENV,
      async () => {
        called = true;
        return new Response("ok");
      },
      undefined,
    );
    expect(res.status).toBe(401);
    expect((await res.json()).error.code).toBe("UNAUTHENTICATED");
    expect(called).toBe(false);
  });

  test("live: petición firmada por el SDK recibe el mismo cuerpo que envió Inngest", async () => {
    const body = { event: { name: "inbound.received", data: { n: 2 } } };
    const header = await sdkHeader(body, KEY);
    let received = "";
    const res = await guardInngestRequest(
      jsonRequest("POST", body, { "x-inngest-signature": header }),
      LIVE_ENV,
      async (req) => {
        received = await req.text();
        return new Response("ok", { status: 200 });
      },
      undefined,
    );
    expect(res.status).toBe(200);
    expect(JSON.parse(received)).toEqual(body);
  });

  test("live: GET firmado se reenvía al manejador; GET sin firma no", async () => {
    const header = await sdkHeader("", KEY);
    const ok = await guardInngestRequest(
      new NextRequest("http://localhost:3009/api/inngest", { headers: { "x-inngest-signature": header } }),
      LIVE_ENV,
      async () => new Response("introspección"),
      undefined,
    );
    expect(ok.status).toBe(200);
    const denied = await guardInngestRequest(
      new NextRequest("http://localhost:3009/api/inngest"),
      LIVE_ENV,
      async () => new Response("introspección"),
      undefined,
    );
    expect(denied.status).toBe(401);
  });

  test("mock (DATA_MODE=mock, no producción): abierta sin firma", async () => {
    let called = false;
    const res = await guardInngestRequest(
      jsonRequest("POST", { a: 1 }),
      { ...MOCK_ENV, INNGEST_SIGNING_KEY: undefined },
      async () => {
        called = true;
        return new Response("ok", { status: 200 });
      },
      undefined,
    );
    expect(res.status).toBe(200);
    expect(called).toBe(true);
  });

  test("mock en producción no abre la ruta: vuelve a exigir firma", async () => {
    const res = await guardInngestRequest(
      jsonRequest("POST", { a: 1 }),
      { DATA_MODE: "mock", NODE_ENV: "production", INNGEST_SIGNING_KEY: KEY },
      async () => new Response("ok"),
      undefined,
    );
    expect(res.status).toBe(401);
  });
});

test.describe("E12 · /api/inngest por HTTP en live", () => {
  test("POST sin firma -> 401", async ({ request }) => {
    const res = await request.post(`${LIVE}/api/inngest`, { data: { event: { name: "x" } } });
    expect(res.status()).toBe(401);
    expect((await res.json()).error.code).toBe("UNAUTHENTICATED");
  });

  test("PUT sin firma -> 401", async ({ request }) => {
    expect((await request.put(`${LIVE}/api/inngest`, { data: {} })).status()).toBe(401);
  });

  test("GET sin firma -> 401", async ({ request }) => {
    expect((await request.get(`${LIVE}/api/inngest`)).status()).toBe(401);
  });

  test("firma inventada -> 401", async ({ request }) => {
    const ts = Math.round(Date.now() / 1000);
    const res = await request.post(`${LIVE}/api/inngest`, {
      data: { event: { name: "x" } },
      headers: { "x-inngest-signature": `t=${ts}&s=${"0".repeat(64)}` },
    });
    expect(res.status()).toBe(401);
  });
});
