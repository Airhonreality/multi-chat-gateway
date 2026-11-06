import { describe, expect, it } from "vitest";
import { computeSignature, verifyMetaSignature } from "../src/signature";
import { verifySubscription } from "../src/subscription";
import { CloudApiChannel } from "../src/channel";
import { TEST_SECRETS, loadFixture, makeConfig } from "./helpers";

const body = JSON.stringify({ object: "whatsapp_business_account", entry: [] });
const secret = TEST_SECRETS.appSecret;

describe("verificación de X-Hub-Signature-256", () => {
  it("acepta la firma HMAC-SHA256 correcta del cuerpo crudo", () => {
    const headers = { "X-Hub-Signature-256": computeSignature(secret, body) };
    expect(verifyMetaSignature(headers, body, secret)).toEqual({ ok: true });
  });

  it("acepta el nombre de cabecera en minúsculas", () => {
    const headers = { "x-hub-signature-256": computeSignature(secret, body) };
    expect(verifyMetaSignature(headers, body, secret).ok).toBe(true);
  });

  it("rechaza un cuerpo alterado aunque la firma sea de otro cuerpo válido", () => {
    const headers = { "x-hub-signature-256": computeSignature(secret, body) };
    expect(verifyMetaSignature(headers, body + " ", secret)).toEqual({ ok: false, code: "SIGNATURE_MISMATCH" });
  });

  it("rechaza firmas hechas con otro secreto", () => {
    const headers = { "x-hub-signature-256": computeSignature("OTRO-SECRETO-FALSO", body) };
    expect(verifyMetaSignature(headers, body, secret)).toEqual({ ok: false, code: "SIGNATURE_MISMATCH" });
  });

  it("rechaza cabecera ausente o vacía", () => {
    expect(verifyMetaSignature({}, body, secret)).toEqual({ ok: false, code: "SIGNATURE_MISSING" });
    expect(verifyMetaSignature({ "x-hub-signature-256": "" }, body, secret)).toEqual({ ok: false, code: "SIGNATURE_MISSING" });
  });

  it("rechaza firmas malformadas: prefijo distinto, longitud, mayúsculas o no hexadecimal", () => {
    const hex = computeSignature(secret, body).slice("sha256=".length);
    const malformed = [
      "sha1=" + hex,
      "sha256=" + hex.slice(0, 63),
      "sha256=" + hex.toUpperCase(),
      "sha256=" + "z".repeat(64),
      hex,
      "sha256=valid",
      "sha256=tamperado",
    ];
    for (const value of malformed) {
      expect(verifyMetaSignature({ "x-hub-signature-256": value }, body, secret)).toEqual({
        ok: false,
        code: "SIGNATURE_MALFORMED",
      });
    }
  });

  it("verifica sobre bytes: el cuerpo se toma tal cual llega, no re-serializado", async () => {
    const raw = await loadFixture("webhook-text");
    const reserialized = JSON.stringify(JSON.parse(raw));
    const headers = { "x-hub-signature-256": computeSignature(secret, raw) };
    expect(verifyMetaSignature(headers, raw, secret).ok).toBe(true);
    if (reserialized !== raw) {
      expect(verifyMetaSignature(headers, reserialized, secret).ok).toBe(false);
    }
  });

  it("acepta cuerpos en bytes UTF-8 (Uint8Array)", () => {
    const bytes = new TextEncoder().encode(body);
    const headers = { "x-hub-signature-256": computeSignature(secret, bytes) };
    expect(verifyMetaSignature(headers, bytes, secret).ok).toBe(true);
  });

  it("no acepta si el App Secret configurado está vacío", () => {
    const headers = { "x-hub-signature-256": computeSignature("", body) };
    expect(verifyMetaSignature(headers, body, "").ok).toBe(false);
  });
});

describe("verificación de suscripción del webhook (GET)", () => {
  const token = TEST_SECRETS.verifyToken;

  it("devuelve hub.challenge con subscribe y token correcto", () => {
    expect(
      verifySubscription({ "hub.mode": "subscribe", "hub.verify_token": token, "hub.challenge": "1158201444" }, token),
    ).toEqual({ status: 200, body: "1158201444" });
  });

  it("rechaza token incorrecto", () => {
    expect(
      verifySubscription({ "hub.mode": "subscribe", "hub.verify_token": "otro", "hub.challenge": "1" }, token),
    ).toEqual({ status: 403 });
  });

  it("rechaza modos distintos de subscribe", () => {
    expect(
      verifySubscription({ "hub.mode": "unsubscribe", "hub.verify_token": token, "hub.challenge": "1" }, token).status,
    ).toBe(403);
  });

  it("rechaza petición sin challenge o sin token", () => {
    expect(verifySubscription({ "hub.mode": "subscribe", "hub.verify_token": token }, token).status).toBe(403);
    expect(verifySubscription({ "hub.mode": "subscribe", "hub.challenge": "1" }, token).status).toBe(403);
  });

  it("nunca acepta si el token configurado está vacío", () => {
    expect(verifySubscription({ "hub.mode": "subscribe", "hub.verify_token": "", "hub.challenge": "1" }, "").status).toBe(403);
  });
});

describe("adaptador de producción: firmas falsas rechazadas (sin arnés)", () => {
  // Verificación a través de CloudApiChannel, la misma ruta que usa el webhook real.
  const channel = new CloudApiChannel(makeConfig());
  const verify = (value: string) =>
    channel.verifyInbound({ headers: { "x-hub-signature-256": value }, body }, TEST_SECRETS);

  it("acepta la firma HMAC real del cuerpo con el App Secret configurado", () => {
    expect(verify(computeSignature(TEST_SECRETS.appSecret, body)).ok).toBe(true);
  });

  it.each([
    ["el marcador literal sha256=valid", "sha256=valid"],
    ["el marcador sha256=tamperado", "sha256=tamperado"],
    ["un digest de ceros con formato correcto", "sha256=" + "0".repeat(64)],
    ["una firma HMAC con otro secreto", computeSignature("OTRO-SECRETO-FALSO", body)],
    ["una firma HMAC de otro cuerpo", computeSignature(TEST_SECRETS.appSecret, body + " ")],
  ])("rechaza %s", (_label, value) => {
    expect(verify(value).ok).toBe(false);
  });
});
