import { describe, expect, it } from "vitest";
import { CONTACT, makeHarness, waMessage } from "./helpers";

const AHORA_S = 1_750_000_000;
const AHORA_MS = AHORA_S * 1_000;
const CLAVE_BACKFILL = `backfill|${CONTACT}`;

/** Mensaje de texto recibido (no propio) con timestamp en segundos. */
function entrante(id: string, seconds: number) {
  return waMessage({ id, seconds, message: { conversation: "hola" } });
}

describe("ancla entrante en un chat cerrado (regla A)", () => {
  it("un chat complete sin cursor ni backfill, al llegar su primer mensaje entrante, vuelve a pendiente y encola el backfill", () => {
    const h = makeHarness();
    h.store.setMeta("sync_complete", "1");
    // La sincronización terminó sin cursor: la regla A dejó el chat complete y sin elemento de backfill.
    h.store.ensureChat(CONTACT, "individual", null);
    h.store.setChatState(CONTACT, "complete");

    h.service.captureRealtime(entrante("ENTRANTE-1", AHORA_S - 3_600));

    expect(h.store.getChat(CONTACT)?.state).toBe("pending");
    expect(h.store.itemByKey(CLAVE_BACKFILL)).toMatchObject({ kind: "backfill_chat", status: "pending" });
  });

  it("un chat complete que ya recorrió su historial no se reabre con un mensaje nuevo", () => {
    const h = makeHarness();
    h.store.setMeta("sync_complete", "1");
    h.store.ensureChat(CONTACT, "individual", null);
    h.store.advanceCursor(CONTACT, '{"id":"VIEJO"}', AHORA_S - 7_200);
    h.store.setChatState(CONTACT, "complete");
    // El backfill ya corrió y terminó: su elemento está hecho (la cola usa milisegundos).
    h.store.enqueue("backfill_chat", CLAVE_BACKFILL, { chatJid: CONTACT }, AHORA_MS);
    const reclamado = h.store.claim(["backfill_chat"], AHORA_MS);
    h.store.complete(reclamado!.id);

    h.service.captureRealtime(entrante("ENTRANTE-2", AHORA_S - 60));

    expect(h.store.getChat(CONTACT)?.state).toBe("complete");
    expect(h.store.itemByKey(CLAVE_BACKFILL)?.status).toBe("done");
  });

  it("un chat complete sin cursor que solo recibe mensajes propios no se reabre", () => {
    const h = makeHarness();
    h.store.setMeta("sync_complete", "1");
    h.store.ensureChat(CONTACT, "individual", null);
    h.store.setChatState(CONTACT, "complete");

    h.service.captureRealtime(waMessage({ id: "PROPIO", fromMe: true, seconds: AHORA_S - 60, message: { conversation: "yo" } }));

    expect(h.store.getChat(CONTACT)?.state).toBe("complete");
    expect(h.store.itemByKey(CLAVE_BACKFILL)).toBeNull();
  });
});
