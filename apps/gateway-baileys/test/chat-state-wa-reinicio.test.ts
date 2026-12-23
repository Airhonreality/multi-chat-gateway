import { mkdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { makeHarness, syncBatch, waMessage } from "./helpers";

/*
 * H5 (gateway) y reinicios: un estado de chat que el núcleo no puede aplicar (chat sin conversación) y uno pendiente de
 * enviar deben sobrevivir a un reinicio del proceso. Baileys no vuelve a informar de los chats al reconectar con la
 * sincronización ya hecha, así que lo que solo vive en memoria se pierde para siempre.
 */

const A = "5215510000001@s.whatsapp.net";
const RAIZ = path.join(os.homedir(), ".cache", "mcg-work", "pruebas-estados-wa");

afterEach(() => {
  vi.useRealTimers();
});

function archivoNuevo(nombre: string): string {
  mkdirSync(RAIZ, { recursive: true });
  return path.join(RAIZ, `${nombre}-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.sqlite`);
}

describe("estados de chat de WhatsApp tras reiniciar el proceso", () => {
  it("un estado diferido (sin conversación) sobrevive al reinicio y se envía cuando llega un mensaje del chat", async () => {
    vi.useFakeTimers();
    const file = archivoNuevo("diferido");
    const antes = makeHarness({ file });
    antes.core.postWaChatStates.mockResolvedValueOnce([{ chatJid: A, ok: true, aplicado: false }]);
    antes.service.captureWaChatState([{ id: A, archived: true }], false);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(antes.core.postWaChatStates).toHaveBeenCalledTimes(1);
    antes.store.close();

    // Reinicio: proceso nuevo sobre la misma base. El núcleo ya tiene la conversación cuando llega el mensaje.
    const despues = makeHarness({ file });
    despues.service.captureSync(syncBatch({ messages: [waMessage({ id: "P1", jid: A, message: { conversation: "hola" } })] }));
    await despues.service.drain();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(despues.core.waChatStates.flat().map((e) => [e.chatJid, e.archived])).toEqual([[A, true]]);
    despues.store.close();
  });

  it("un estado pendiente de envío que no llegó a salir antes del reinicio se envía tras él", async () => {
    vi.useFakeTimers();
    const file = archivoNuevo("pendiente");
    const antes = makeHarness({ file });
    antes.service.captureWaChatState([{ id: A, archived: true }], false);
    antes.store.close();

    const despues = makeHarness({ file });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(despues.core.waChatStates.flat().map((e) => [e.chatJid, e.archived])).toEqual([[A, true]]);
    despues.store.close();
  });
});
