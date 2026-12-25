import { describe, expect, it } from "vitest";
import {
  DELIVERED_TIMEOUT_CODE,
  GATEWAY_DELIVERED_TIMEOUT_MS,
  MemoryGatewayCommandStore,
  reapStaleDeliveredCommands,
} from "../src";

// Barrido de comandos `delivered` sin acuse: nunca reenvía, solo pasa a `unknown` tras el plazo.
const GW = "gw-1";
const T0 = new Date("2026-01-01T10:00:00Z");
const base = { organizationId: "org", channelId: "ch", gatewayId: GW, jid: "34600000001@s.whatsapp.net", text: "hola", now: T0 };

describe("barrido de comandos delivered sin acuse", () => {
  it("un delivered más viejo que el plazo pasa a unknown con DELIVERED_TIMEOUT; uno reciente no", async () => {
    const store = new MemoryGatewayCommandStore();
    await store.enqueue({ ...base, id: "viejo" });
    await store.claim(GW, 10, T0);
    const tarde = new Date(T0.getTime() + 5 * 60_000);
    await store.enqueue({ ...base, id: "reciente", now: tarde });
    await store.claim(GW, 10, tarde);

    const enElPlazo = new Date(T0.getTime() + GATEWAY_DELIVERED_TIMEOUT_MS);
    expect(await reapStaleDeliveredCommands(store, enElPlazo)).toBe(1);
    const viejo = await store.find("viejo", "org");
    expect(viejo).toMatchObject({ status: "unknown", errorCode: DELIVERED_TIMEOUT_CODE, text: null });
    expect(await store.find("reciente", "org")).toMatchObject({ status: "delivered" });
  });

  it("no toca queued, sent ni rejected, y no vuelve nada a queued", async () => {
    const store = new MemoryGatewayCommandStore();
    await store.enqueue({ ...base, id: "encolado" });
    await store.enqueue({ ...base, id: "enviado" });
    await store.claim(GW, 1, T0); // reclama solo "encolado" (orden de llegada)
    await store.ack(GW, "encolado", { status: "sent", providerMessageId: "wa-1" }, T0);
    const despues = new Date(T0.getTime() + 2 * GATEWAY_DELIVERED_TIMEOUT_MS);
    expect(await reapStaleDeliveredCommands(store, despues)).toBe(0);
    expect(await store.find("encolado", "org")).toMatchObject({ status: "sent", providerMessageId: "wa-1" });
    expect(await store.find("enviado", "org")).toMatchObject({ status: "queued" });
  });

  it("un acuse tardío tras el barrido no aplica: el comando sigue unknown y no se reenvía", async () => {
    const store = new MemoryGatewayCommandStore();
    await store.enqueue({ ...base, id: "x" });
    await store.claim(GW, 10, T0);
    await reapStaleDeliveredCommands(store, new Date(T0.getTime() + GATEWAY_DELIVERED_TIMEOUT_MS + 1));
    const aplicado = await store.ack(GW, "x", { status: "sent", providerMessageId: "wa-tarde" }, T0);
    expect(aplicado).toBe(false);
    expect(await store.find("x", "org")).toMatchObject({ status: "unknown" });
    expect(await store.claim(GW, 10, T0)).toEqual([]);
  });
});
