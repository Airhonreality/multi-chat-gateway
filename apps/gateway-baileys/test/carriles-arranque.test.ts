import { describe, expect, it, vi } from "vitest";
import { HistoryService } from "../src/history/service";
import { InfraError } from "../src/protocol";
import { CHANNEL, CONTACT, makeHarness, ORG, silentLogger, syncBatch, TEST_CONFIG, waMessage } from "./helpers";

const RELOJ = 1_750_000_000_000;

describe("arranque: filas running que dejó otro proceso", () => {
  it("al arrancar, las filas running de un proceso anterior vuelven a pending y el carril las procesa", async () => {
    const h = makeHarness({ realSleep: true });
    h.service.captureSync(syncBatch({ messages: [waMessage({ id: "R1", message: { conversation: "hola" } })] }));
    // El proceso anterior reclamó el elemento y se paró sin terminarlo.
    expect(h.store.claim(["message"], RELOJ)?.status).toBe("running");
    const clave = `${CONTACT}|R1|msg`;

    // Proceso nuevo sobre la misma base.
    const nuevo = new HistoryService({
      store: h.store,
      core: h.core,
      net: h.net,
      uploader: h.uploader,
      config: { ...TEST_CONFIG },
      organizationId: ORG,
      channelId: CHANNEL,
      logger: silentLogger(),
      now: () => RELOJ,
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, Math.min(ms, 5))),
      random: () => 0.5,
      progressIntervalMs: 1_000_000,
    });
    nuevo.start();
    try {
      // Sin recuperación la fila se quedaría en running para siempre (ningún carril la reclama). Llega a done solo si
      // el arranque la devolvió a pending y el carril la volvió a reclamar.
      await vi.waitFor(() => expect(h.store.itemByKey(clave)?.status).toBe("done"), { timeout: 3_000 });
    } finally {
      nuevo.stop();
    }
  });
});

describe("carril de medios: reanuda cuando el socket vuelve", () => {
  it("un medio que falló sin socket se reintenta y se publica cuando el socket vuelve", async () => {
    const h = makeHarness();
    h.service.captureSync(
      syncBatch({ messages: [waMessage({ id: "M1", message: { imageMessage: { mimetype: "image/jpeg", fileLength: 18 } } })] }),
    );
    h.net.isConnected = false;
    h.net.downloadMedia.mockImplementation(async () => {
      if (!h.net.isConnected) throw new InfraError("socket_no_conectado");
      return Buffer.from("contenido");
    });

    expect(await h.service.processOne(["media"])).toBe("infra");
    expect(h.store.itemByKey(`${CONTACT}|M1|msg`)?.status).toBe("pending");

    h.net.isConnected = true;
    h.advance(60_000);
    expect(await h.service.processOne(["media"])).toBe("processed");
    expect(h.store.itemByKey(`${CONTACT}|M1|msg`)?.status).toBe("done");
  });
});
