import { describe, expect, it } from "vitest";
import { CONTACT, makeHarness, syncBatch, waMessage } from "./helpers";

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

describe("ancla válida y fin de chat (DP6, D50, D3)", () => {
  it("un chat sin mensajes no queda complete: sin ancla válida pasa a partial con motivo sin_ancla_valida", () => {
    const h = makeHarness();
    h.service.captureSync(syncBatch({ messages: [], chats: [{ id: CONTACT, name: "Vacío" }], isLatest: true }));

    expect(h.store.getChat(CONTACT)).toMatchObject({ state: "partial", motivo: "sin_ancla_valida" });
  });

  it("un chat que solo tiene mensajes propios se recorre desde su mensaje propio, sin script", () => {
    const h = makeHarness();
    h.service.captureRealtime(waMessage({ id: "PROPIO", fromMe: true, seconds: AHORA_S - 60, message: { conversation: "yo" } }));

    expect(JSON.parse(h.store.getChat(CONTACT)?.oldestKey ?? "null")).toMatchObject({ id: "PROPIO", fromMe: true });
    expect(h.store.itemByKey(CLAVE_BACKFILL)).toMatchObject({ kind: "backfill_chat", status: "pending" });
  });

  it("una respuesta vacía a una petición con ancla propia no cierra el chat: queda partial con motivo sin_ancla_valida", async () => {
    const h = makeHarness();
    h.service.captureRealtime(waMessage({ id: "PROPIO", fromMe: true, seconds: AHORA_S - 60, message: { conversation: "yo" } }));
    h.net.fetchOlder.mockImplementation(async () => {
      const sid = "sid-vacio-propio";
      setImmediate(() => h.service.captureSync(syncBatch({ messages: [], onDemandSessionId: sid })));
      return sid;
    });

    await h.service.drain();

    expect(h.store.getChat(CONTACT)).toMatchObject({ state: "partial", motivo: "sin_ancla_valida" });
  });

  it("una respuesta vacía con ancla entrante válida completa el chat con motivo completo_segun_whatsapp", async () => {
    const h = makeHarness();
    h.service.anchorRealtime(entrante("ANCLA", AHORA_S - 3_600));
    h.net.fetchOlder.mockImplementation(async () => {
      const sid = "sid-vacio-entrante";
      setImmediate(() => h.service.captureSync(syncBatch({ messages: [], onDemandSessionId: sid })));
      return sid;
    });

    await h.service.drain();

    expect(h.store.getChat(CONTACT)).toMatchObject({ state: "complete", motivo: "completo_segun_whatsapp" });
  });

  it("una respuesta por debajo del límite, con ancla válida, completa el chat sin pedir más", async () => {
    const h = makeHarness();
    h.service.anchorRealtime(entrante("ANCLA", AHORA_S - 3_600));
    // Dos mensajes con blockSize 50 (TEST_CONFIG): menos que el límite, así que es el fin de historial (D3).
    h.net.fetchOlder.mockImplementationOnce(async () => {
      const sid = "sid-corta";
      setImmediate(() =>
        h.service.captureSync(
          syncBatch({ messages: [entrante("ANTIGUO-1", AHORA_S - 3_700), entrante("ANTIGUO-2", AHORA_S - 3_800)], onDemandSessionId: sid }),
        ),
      );
      return sid;
    });
    h.net.fetchOlder.mockImplementation(async () => {
      throw new Error("no debía pedir más historial tras una respuesta por debajo del límite");
    });

    await h.service.drain();

    expect(h.net.fetchOlder).toHaveBeenCalledTimes(1);
    expect(h.store.getChat(CONTACT)).toMatchObject({ state: "complete", motivo: "completo_segun_whatsapp" });
  });

  it("una respuesta no vacía que no avanza el cursor deja partial con motivo cursor_no_avanza, no complete", async () => {
    const h = makeHarness();
    h.service.anchorRealtime(entrante("ANCLA", AHORA_S - 3_600));
    h.net.fetchOlder.mockImplementation(async () => {
      const sid = "sid-no-avanza";
      // Un mensaje propio anterior al ancla: el cursor es entrante, así que el propio no lo mueve (DP6).
      const propio = waMessage({ id: "PROPIO-ANTIGUO", fromMe: true, seconds: AHORA_S - 3_700, message: { conversation: "yo" } });
      setImmediate(() => h.service.captureSync(syncBatch({ messages: [propio], onDemandSessionId: sid })));
      return sid;
    });

    await h.service.drain();

    expect(h.store.getChat(CONTACT)).toMatchObject({ state: "partial", motivo: "cursor_no_avanza" });
  });

  it("un mensaje entrante que llega a un chat partial sin ancla válida reabre su recorrido", () => {
    const h = makeHarness();
    h.service.captureSync(syncBatch({ messages: [], chats: [{ id: CONTACT, name: "Ana" }], isLatest: true }));
    expect(h.store.getChat(CONTACT)).toMatchObject({ state: "partial", motivo: "sin_ancla_valida" });

    h.service.captureRealtime(entrante("ENTRANTE-TARDIO", AHORA_S - 60));

    expect(h.store.getChat(CONTACT)).toMatchObject({ state: "pending" });
    expect(h.store.itemByKey(CLAVE_BACKFILL)).toMatchObject({ kind: "backfill_chat", status: "pending" });
  });

  it("una ancla entrante sustituye al cursor propio aunque sea más reciente (D3: cursor entrante si existe) (guarda)", () => {
    const h = makeHarness();
    h.service.captureRealtime(waMessage({ id: "PROPIO", fromMe: true, seconds: AHORA_S - 3_600, message: { conversation: "yo" } }));
    h.service.captureRealtime(entrante("ENTRANTE-RECIENTE", AHORA_S - 60));

    expect(JSON.parse(h.store.getChat(CONTACT)?.oldestKey ?? "null")).toMatchObject({ id: "ENTRANTE-RECIENTE", fromMe: false });
  });
});
