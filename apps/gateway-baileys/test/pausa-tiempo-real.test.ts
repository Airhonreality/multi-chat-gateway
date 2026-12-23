import { describe, expect, it } from "vitest";
import { CONTACT, makeHarness, syncBatch, waMessage } from "./helpers";

/*
 * D140: la pausa de la importación de historial no frena el tiempo real. Un mensaje en vivo capturado con la importación
 * pausada debe publicarse; un mensaje de historial queda en cola hasta reanudar.
 */
describe("pausa de la importación (D140) y tiempo real", () => {
  it("con la importación pausada, un mensaje en vivo se publica y uno de historial espera en cola", async () => {
    const h = makeHarness({ realSleep: true });
    h.service.start();
    try {
      await h.service.control({ action: "pause" });
      h.service.captureSync(syncBatch({ messages: [waMessage({ id: "H1", message: { conversation: "historia" } })] }));
      h.service.captureRealtime(waMessage({ id: "L1", fromMe: true, message: { conversation: "en vivo" } }));

      const deadline = Date.now() + 3000;
      while (!h.core.posted.some((e) => e.providerMessageId === "L1")) {
        if (Date.now() > deadline) throw new Error("el mensaje en vivo no se publicó con la pausa activa");
        await new Promise((resolve) => setTimeout(resolve, 20));
      }

      expect(h.core.posted.map((e) => e.providerMessageId)).toEqual(["L1"]);
      expect(h.store.itemByKey(`${CONTACT}|H1|msg`)?.status).toBe("pending");
    } finally {
      h.service.stop();
    }
  });
});
