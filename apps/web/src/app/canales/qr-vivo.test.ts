import { describe, expect, it } from "vitest";
import {
  consultarQrDelGateway,
  decidirQrVigente,
  urlDelGateway,
  type QrPendiente,
  type RespuestaGatewayQr,
} from "./qr-vivo";

const AHORA = new Date("2026-12-18T10:00:00.000Z");
const hace = (segundos: number): Date => new Date(AHORA.getTime() - segundos * 1000);

function fetchQueResponde(cuerpo: string, status = 200) {
  const llamadas: Array<{ url: string; init?: RequestInit }> = [];
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    llamadas.push({ url: String(url), init });
    return new Response(cuerpo, { status, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return { fetchImpl, llamadas };
}

const TOKEN = "k".repeat(43);

describe("consultarQrDelGateway", () => {
  it("lee el QR pendiente del gateway en GET /api/gateway/qr, sin caché, con el token como Bearer", async () => {
    const { fetchImpl, llamadas } = fetchQueResponde(JSON.stringify({ qr: "2@texto-de-prueba" }));
    const respuesta = await consultarQrDelGateway("http://127.0.0.1:8080/", { fetchImpl, token: TOKEN });
    expect(respuesta).toEqual({ alcanzable: true, qr: "2@texto-de-prueba" });
    expect(llamadas).toHaveLength(1);
    expect(llamadas[0].url).toBe("http://127.0.0.1:8080/api/gateway/qr");
    expect(llamadas[0].init?.cache).toBe("no-store");
    expect(llamadas[0].init?.signal).toBeDefined();
    expect(new Headers(llamadas[0].init?.headers).get("authorization")).toBe(`Bearer ${TOKEN}`);
  });

  it("sin token no pregunta al gateway (respondería 401) y no queda alcanzable", async () => {
    const { fetchImpl, llamadas } = fetchQueResponde(JSON.stringify({ qr: "2@x" }));
    expect(await consultarQrDelGateway("http://127.0.0.1:8080", { fetchImpl, token: null })).toEqual({ alcanzable: false });
    expect(await consultarQrDelGateway("http://127.0.0.1:8080", { fetchImpl })).toEqual({ alcanzable: false });
    expect(llamadas).toHaveLength(0);
  });

  it("token incorrecto o ausente en el gateway (401): no alcanzable y sin QR", async () => {
    const { fetchImpl } = fetchQueResponde(JSON.stringify({ error: "no_autorizado" }), 401);
    expect(await consultarQrDelGateway("http://127.0.0.1:8080", { fetchImpl, token: TOKEN })).toEqual({ alcanzable: false });
  });

  it("gateway alcanzable sin QR pendiente (conectado o sin emparejar): qr null", async () => {
    const { fetchImpl } = fetchQueResponde(JSON.stringify({ qr: "" }));
    expect(await consultarQrDelGateway("http://127.0.0.1:8080", { fetchImpl, token: TOKEN })).toEqual({ alcanzable: true, qr: null });
  });

  it("respuesta que no es 200: no alcanzable", async () => {
    const { fetchImpl } = fetchQueResponde(JSON.stringify({ qr: "2@x" }), 503);
    expect(await consultarQrDelGateway("http://127.0.0.1:8080", { fetchImpl, token: TOKEN })).toEqual({ alcanzable: false });
  });

  it("cuerpo que no es { qr: texto } (otro servicio en el puerto): no alcanzable", async () => {
    expect(await consultarQrDelGateway("http://127.0.0.1:8080", { fetchImpl: fetchQueResponde("<html></html>").fetchImpl, token: TOKEN })).toEqual({
      alcanzable: false,
    });
    expect(
      await consultarQrDelGateway("http://127.0.0.1:8080", { fetchImpl: fetchQueResponde(JSON.stringify({ otro: 1 })).fetchImpl, token: TOKEN }),
    ).toEqual({ alcanzable: false });
  });

  it("conexión rehusada o tiempo agotado: no alcanzable, sin lanzar", async () => {
    const fetchImpl = (async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch;
    expect(await consultarQrDelGateway("http://127.0.0.1:8080", { fetchImpl, token: TOKEN })).toEqual({ alcanzable: false });
  });
});

describe("urlDelGateway", () => {
  it("sin variable usa el gateway local por defecto", () => {
    expect(urlDelGateway({})).toBe("http://127.0.0.1:8080");
    expect(urlDelGateway({ MCG_GATEWAY_URL: "   " })).toBe("http://127.0.0.1:8080");
  });

  it("con MCG_GATEWAY_URL usa esa dirección sin barra final", () => {
    expect(urlDelGateway({ MCG_GATEWAY_URL: "http://10.0.0.5:9000/" })).toBe("http://10.0.0.5:9000");
  });
});

describe("decidirQrVigente", () => {
  const pendienteEnGateway: RespuestaGatewayQr = { alcanzable: true, qr: "2@pendiente" };
  const base = { conectado: false, vivo: true, ultimoQr: null as QrPendiente | null, ahora: AHORA, caducidadMs: 120_000 };

  it("(a) tras reiniciar la web, el gateway vivo con QR pendiente: se muestra aunque no haya registro en memoria", () => {
    const qr = decidirQrVigente({ ...base, respuesta: pendienteEnGateway, ultimoQr: null });
    expect(qr).toEqual({ qr: "2@pendiente", occurredAt: AHORA });
  });

  it("(a) si el QR en vivo coincide con el último persistido, conserva la hora de ese evento", () => {
    const ultimoQr = { qr: "2@pendiente", occurredAt: hace(40) };
    expect(decidirQrVigente({ ...base, respuesta: pendienteEnGateway, ultimoQr })).toEqual(ultimoQr);
  });

  it("(c) con el gateway conectado no se muestra QR, aunque respondiera uno", () => {
    expect(decidirQrVigente({ ...base, conectado: true, respuesta: pendienteEnGateway })).toBeNull();
  });

  it("(c) gateway alcanzable sin QR pendiente: no hay QR", () => {
    expect(decidirQrVigente({ ...base, respuesta: { alcanzable: true, qr: null } })).toBeNull();
  });

  it("(b) gateway no alcanzable y QR persistido fuera de vigencia: no se muestra", () => {
    const ultimoQr = { qr: "2@viejo", occurredAt: hace(180) };
    expect(decidirQrVigente({ ...base, respuesta: { alcanzable: false }, ultimoQr })).toBeNull();
  });

  it("gateway no alcanzable con QR persistido vigente y gateway vivo (p. ej. en otro equipo): se usa el de la base", () => {
    const ultimoQr = { qr: "2@fresco", occurredAt: hace(30) };
    expect(decidirQrVigente({ ...base, respuesta: { alcanzable: false }, ultimoQr })).toEqual(ultimoQr);
  });

  it("gateway no alcanzable y no vivo: aunque el QR de la base sea reciente, no se muestra", () => {
    const ultimoQr = { qr: "2@fresco", occurredAt: hace(30) };
    expect(decidirQrVigente({ ...base, vivo: false, respuesta: { alcanzable: false }, ultimoQr })).toBeNull();
  });

  it("sin respuesta del gateway ni QR en la base: no hay QR", () => {
    expect(decidirQrVigente({ ...base, respuesta: { alcanzable: false } })).toBeNull();
  });
});

describe("urlDelGateway con MCG_GATEWAY_PORT (perfil de prueba)", () => {
  it("sin MCG_GATEWAY_URL, MCG_GATEWAY_PORT elige el puerto local del gateway", () => {
    expect(urlDelGateway({ MCG_GATEWAY_PORT: "8091" })).toBe("http://127.0.0.1:8091");
  });

  it("MCG_GATEWAY_URL manda sobre MCG_GATEWAY_PORT", () => {
    expect(urlDelGateway({ MCG_GATEWAY_URL: "http://10.0.0.5:9000", MCG_GATEWAY_PORT: "8091" })).toBe("http://10.0.0.5:9000");
  });

  it("un MCG_GATEWAY_PORT no válido en la lectura vuelve al 8080 por defecto (solo lectura)", () => {
    expect(urlDelGateway({ MCG_GATEWAY_PORT: "abc" })).toBe("http://127.0.0.1:8080");
  });
});
