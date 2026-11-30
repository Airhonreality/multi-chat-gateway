import { describe, expect, it } from "vitest";
import {
  GATEWAY_PATHS,
  GatewayEnvelope,
  signGatewayRequest,
  verifyGatewayRequest,
} from "../src/protocol";

const SECRET = "secreto-de-prueba-no-real-0123456789abcdef";
const GATEWAY_ID = "6f1c2a40-1d2e-4b7a-9c3d-0e5f6a7b8c9d";
const NOW = 1_800_000_000_000;
const BODY = JSON.stringify({ kind: "health", health: { type: "heartbeat", detail: {} } });

function signed(overrides: Partial<{ body: string; timestampMs: number; path: string; method: string; secret: string }> = {}) {
  return signGatewayRequest({
    secret: overrides.secret ?? SECRET,
    gatewayId: GATEWAY_ID,
    method: overrides.method ?? "POST",
    path: overrides.path ?? GATEWAY_PATHS.events,
    body: overrides.body ?? BODY,
    timestampMs: overrides.timestampMs ?? NOW,
  });
}

function verify(headers: Record<string, string>, body = BODY, path: string = GATEWAY_PATHS.events, method = "POST") {
  return verifyGatewayRequest({ headers, method, path, body, secret: SECRET, now: NOW });
}

describe("firma del gateway (HMAC + anti-replay)", () => {
  it("acepta una firma válida", () => {
    expect(verify(signed())).toEqual({ ok: true });
  });

  it("rechaza un cuerpo alterado con SIGNATURE_MISMATCH", () => {
    const headers = signed();
    expect(verify(headers, BODY.replace("heartbeat", "qr"))).toEqual({ ok: false, code: "SIGNATURE_MISMATCH" });
  });

  it("rechaza una firma de otro endpoint (la ruta forma parte de la firma)", () => {
    expect(verify(signed({ path: GATEWAY_PATHS.commands }))).toEqual({ ok: false, code: "SIGNATURE_MISMATCH" });
  });

  it("rechaza un desfase de 6 minutos (CLOCK_SKEW) y acepta uno de 4", () => {
    const sixMinutesOld = signed({ timestampMs: NOW - 6 * 60 * 1000 });
    expect(verify(sixMinutesOld)).toEqual({ ok: false, code: "CLOCK_SKEW" });
    const fourMinutesOld = signed({ timestampMs: NOW - 4 * 60 * 1000 });
    expect(verify(fourMinutesOld)).toEqual({ ok: true });
  });

  it("rechaza una firma hecha con otro secreto", () => {
    expect(verify(signed({ secret: "otro-secreto-distinto-0123456789abcdef" }))).toEqual({ ok: false, code: "SIGNATURE_MISMATCH" });
  });

  it("rechaza cabeceras ausentes o de formato incorrecto", () => {
    expect(verify({})).toEqual({ ok: false, code: "MISSING_HEADERS" });
    const headers = signed();
    expect(verify({ ...headers, "x-gateway-signature": "sha256=zz" })).toEqual({ ok: false, code: "SIGNATURE_MALFORMED" });
    expect(verify({ ...headers, "x-gateway-timestamp": "ayer" })).toEqual({ ok: false, code: "BAD_TIMESTAMP" });
  });

  it("acepta las cabeceras con mayúsculas (HTTP no distingue, la verificación tampoco)", () => {
    const headers = Object.fromEntries(Object.entries(signed()).map(([k, v]) => [k.replace(/^x-/, "X-"), v]));
    expect(verify(headers)).toEqual({ ok: true });
  });
});

describe("sobres del protocolo", () => {
  it("valida un evento de salud y rechaza uno sin tipo", () => {
    expect(GatewayEnvelope.safeParse(JSON.parse(BODY)).success).toBe(true);
    expect(GatewayEnvelope.safeParse({ kind: "health", health: { detail: {} } }).success).toBe(false);
  });
});
