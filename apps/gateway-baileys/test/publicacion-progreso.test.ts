import { describe, expect, it } from "vitest";
import { InfraError } from "../src/protocol";
import { BASE_SEGUNDOS_PRUEBA, CONTACT, fakeLogger, makeHarness, syncBatch, waMessage } from "./helpers";

/*
 * Publicación de progreso (D-publicación): un progreso igual no se reenvía, un cambio de contenido se publica como mucho
 * cada 5 s, un cambio de estado sale al momento, y los fallos de publicación esperan con espera creciente sin detener la
 * importación.
 */

/** Un lote de `n` mensajes de texto de un mismo chat, con identificadores que no se repiten entre lotes. */
function lote(desde: number, n: number) {
  const messages = Array.from({ length: n }, (_, k) =>
    waMessage({ id: `PUB-${desde + k}`, seconds: BASE_SEGUNDOS_PRUEBA + desde + k, message: { conversation: "hola" } }),
  );
  return syncBatch({ messages, chats: [{ id: CONTACT, name: "Chat" }] });
}

describe("publicación de progreso", () => {
  it("un progreso igual al último aceptado no se reenvía; se repite como latido cada 60 s", async () => {
    const h = makeHarness();
    h.service.captureSync(lote(0, 1));
    await h.service.pushProgress();
    expect(h.core.postProgress).toHaveBeenCalledTimes(1);
    await h.service.pushProgress();
    await h.service.pushProgress();
    expect(h.core.postProgress).toHaveBeenCalledTimes(1);
    h.advance(59_000);
    await h.service.pushProgress();
    expect(h.core.postProgress).toHaveBeenCalledTimes(1);
    h.advance(1_000);
    await h.service.pushProgress();
    expect(h.core.postProgress).toHaveBeenCalledTimes(2);
  });

  it("un cambio de contenido con el mismo estado se publica como mucho cada 5 s", async () => {
    const h = makeHarness();
    h.service.captureSync(lote(0, 1));
    await h.service.pushProgress();
    h.service.captureSync(lote(10, 1));
    await h.service.pushProgress();
    expect(h.core.postProgress).toHaveBeenCalledTimes(1);
    h.advance(4_000);
    await h.service.pushProgress();
    expect(h.core.postProgress).toHaveBeenCalledTimes(1);
    h.advance(1_000);
    await h.service.pushProgress();
    expect(h.core.postProgress).toHaveBeenCalledTimes(2);
    expect(h.core.progress.at(-1)?.queuePending).toBe(2);
  });

  it("un cambio de estado se publica al momento, aunque el último envío sea reciente", async () => {
    const h = makeHarness();
    h.service.captureSync(lote(0, 1));
    await h.service.pushProgress();
    expect(h.core.progress.at(-1)?.state).toBe("importing");
    await h.service.control({ action: "pause" });
    await h.service.pushProgress();
    expect(h.core.progress.at(-1)?.state).toBe("paused");
    expect(h.core.postProgress).toHaveBeenCalledTimes(2);
  });

  it("los fallos de progreso esperan 1 s, 2 s, 4 s… y se intentan seis veces en 60 s, con un aviso por intento", async () => {
    const logger = fakeLogger();
    const h = makeHarness({ logger });
    h.core.postProgress.mockRejectedValue(new InfraError("red caída"));
    h.service.captureSync(lote(0, 1));
    // La publicación se pide cada 250 ms, como harían los eventos y el latido: la espera la decide la ventana.
    for (let t = 0; t < 60_000; t += 250) {
      await h.service.pushProgress();
      h.advance(250);
    }
    expect(h.core.postProgress).toHaveBeenCalledTimes(6);
    expect(logger.warn.mock.calls.filter((c) => c[1] === "history.progress_post_failed")).toHaveLength(6);
  });

  it("un fallo al publicar el progreso no detiene la importación: los mensajes se envían igual", async () => {
    const h = makeHarness();
    h.core.postProgress.mockRejectedValue(new InfraError("red caída"));
    h.service.captureSync(lote(0, 30));
    const publicacion = h.service.pushProgress();
    await h.service.drain();
    await publicacion;
    expect(h.core.posted).toHaveLength(30);
    const cifras = h.store.queueCounts();
    expect(cifras.pending + cifras.running).toBe(0);
    expect(cifras.dead).toBe(0);
  });
});
