import { describe, expect, it } from "vitest";
import { AblyRealtimeAdapter, createAblyRestClient } from "../src/index";
import { CONV_A1, FAKE_API_KEY, ORG_A, event, fakeAbly } from "./helpers";

/* (e) La API key nunca aparece en logs ni respuestas. El adaptador no escribe logs; aquí se
   comprueba que ni sus errores ni sus resultados contienen la clave, incluso si el proveedor la cita. */
describe("redacción de la clave de Ably", () => {
  it("el resultado de publicar y de firmar no contiene la clave", async () => {
    const client = fakeAbly();
    const adapter = new AblyRealtimeAdapter(client);
    await adapter.publish(`conv:${CONV_A1}`, event());
    const issued = await adapter.createTokenRequest({ organizationId: ORG_A, conversationIds: [CONV_A1] });
    const dump = JSON.stringify({ publishes: client.publishes, tokenParams: client.tokenParams, issued });
    expect(dump).not.toContain("FAKE-SECRET-VALUE");
    expect(dump).not.toContain(FAKE_API_KEY);
  });

  it("un error de inicialización del cliente real no cita la clave", () => {
    // Clave con formato inválido: el SDK la rechaza y el error propio no debe repetirla.
    const attempt = () => createAblyRestClient("no-es-una-clave-valida FAKE-SECRET-VALUE");
    expect(attempt).toThrowError(expect.objectContaining({ code: "CLIENT_INIT_FAILED" }));
    try {
      attempt();
    } catch (error) {
      expect(String(error) + JSON.stringify(error)).not.toContain("FAKE-SECRET-VALUE");
    }
  });

  it("el adaptador no escribe en consola al fallar", async () => {
    const client = fakeAbly();
    client.failPublishWith = new Error(FAKE_API_KEY);
    const calls: unknown[][] = [];
    const originals = { log: console.log, warn: console.warn, error: console.error, info: console.info };
    for (const key of ["log", "warn", "error", "info"] as const) {
      console[key] = (...args: unknown[]) => calls.push(args);
    }
    try {
      await new AblyRealtimeAdapter(client).publish(`conv:${CONV_A1}`, event()).catch(() => undefined);
    } finally {
      Object.assign(console, originals);
    }
    expect(calls).toEqual([]);
  });
});
