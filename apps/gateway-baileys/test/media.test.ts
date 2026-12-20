import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadHistoryConfig } from "../src/config";
import type { HistoryCore } from "../src/protocol";
import { InfraError } from "../src/protocol";
import { createFetchUploader, uploadMedia } from "../src/history/media";
import { CONTACT, makeHarness, syncBatch, waMessage } from "./helpers";

/** Servidor local real: `hang` no responde nunca; si no, responde 200 con ETag y guarda el cuerpo recibido. */
async function localServer(mode: "hang" | "ok" | "ok-sin-etag") {
  const received: Buffer[] = [];
  const handler = (req: IncomingMessage, res: ServerResponse) => {
    if (mode === "hang") {
      req.resume();
      return;
    }
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      received.push(Buffer.concat(chunks));
      res.writeHead(200, mode === "ok" ? { etag: '"srv-etag"' } : {});
      res.end();
    });
  };
  const server: Server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/objeto`,
    received,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

/** Núcleo mínimo: plan en modo local con una sola URL (el PUT va al servidor de prueba). */
function coreWithPlan(url: string) {
  return {
    planMedia: vi.fn(async () => ({
      objectKey: "media/test/obj",
      alreadyStored: false,
      mode: "local",
      uploadId: null,
      partSize: null,
      parts: [{ partNumber: 1, url, expiresAt: "2030-01-01T00:00:00.000Z" }],
    })),
    completeMedia: vi.fn(async () => undefined),
    abortMedia: vi.fn(async () => undefined),
  };
}

const BYTES = new Uint8Array([1, 2, 3, 4, 5]);

describe("subida de medios: tiempo límite", () => {
  let servers: Array<{ close: () => Promise<void> }> = [];

  afterEach(async () => {
    await Promise.all(servers.map((s) => s.close()));
    servers = [];
    delete process.env.GATEWAY_HISTORY_UPLOAD_TIMEOUT_MS;
  });

  it("(a) una subida que se cuelga se corta y queda como InfraError por timeout de subida", async () => {
    const server = await localServer("hang");
    servers.push(server);
    const uploader = createFetchUploader(300);
    const started = Date.now();

    const error = await uploader.put(server.url, BYTES, "image/jpeg").catch((e: unknown) => e);

    expect(error).toBeInstanceOf(InfraError);
    expect((error as Error).message).toContain("timeout de subida tras 300 ms");
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  it("(a) desde uploadMedia, el timeout sigue siendo InfraError (se reintenta sin gastar intento)", async () => {
    const server = await localServer("hang");
    servers.push(server);
    const deps = {
      core: coreWithPlan(server.url) as unknown as HistoryCore,
      uploader: createFetchUploader(300),
      sleep: async () => undefined,
      partRetries: 0,
      retryBaseMs: 1,
    };

    const error = await uploadMedia(deps, { bytes: BYTES, sha256: "abc", mimeType: "image/jpeg" }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(InfraError);
    expect((error as Error).message).toContain("timeout de subida");
  });

  it("(a) en el servicio, un timeout deja el elemento pendiente sin consumir intentos", async () => {
    const h = makeHarness();
    // Timeout en todos los intentos de la parte (1 + 3 reintentos): el paso falla como infraestructura.
    h.uploader.put.mockRejectedValue(new InfraError("timeout de subida tras 60000 ms"));
    h.service.captureSync(
      syncBatch({ messages: [waMessage({ id: "IMG", message: { imageMessage: { mimetype: "image/jpeg", fileLength: 18 } } })] }),
    );
    await h.service.drain();
    // El medio queda pendiente (no pasa a dead), sin completar la subida.
    expect(h.store.queueCounts().pending).toBe(1);
    expect(h.store.queueCounts().dead).toBe(0);
    expect(h.core.completeMedia).not.toHaveBeenCalled();
    // Cuando el almacenamiento responde, el mismo elemento termina bien.
    h.uploader.put.mockResolvedValue({ etag: '"e-ok"' });
    // Un minuto basta para el reintento con backoff y queda dentro del tope de en_espera_infra (I-F1, 60 min).
    h.advance(60_000);
    await h.service.drain();
    expect(h.core.completeMedia).toHaveBeenCalledTimes(1);
  });

  it("(b) una subida correcta no cambia: devuelve el ETag y envía los bytes tal cual", async () => {
    const server = await localServer("ok");
    servers.push(server);
    const uploader = createFetchUploader(5_000);

    const result = await uploader.put(server.url, BYTES, "image/jpeg");

    expect(result).toEqual({ etag: '"srv-etag"' });
    expect(server.received).toHaveLength(1);
    expect(Array.from(server.received[0]!)).toEqual([1, 2, 3, 4, 5]);
  });

  it("(b) uploadMedia con servidor sano termina con uploaded: true y cierra sin abortar", async () => {
    const server = await localServer("ok");
    servers.push(server);
    const core = coreWithPlan(server.url);
    const deps = { core: core as unknown as HistoryCore, uploader: createFetchUploader(), sleep: async () => undefined, partRetries: 0, retryBaseMs: 1 };

    const result = await uploadMedia(deps, { bytes: BYTES, sha256: "abc", mimeType: "image/jpeg" });

    expect(result).toEqual({ objectKey: "media/test/obj", uploaded: true });
    expect(core.abortMedia).not.toHaveBeenCalled();
  });

  it("(d) modo local: tras el PUT se cierra con media/complete (uploadId null) para que el registro pase a stored", async () => {
    const server = await localServer("ok");
    servers.push(server);
    const core = coreWithPlan(server.url);
    const deps = { core: core as unknown as HistoryCore, uploader: createFetchUploader(), sleep: async () => undefined, partRetries: 0, retryBaseMs: 1 };

    await uploadMedia(deps, { bytes: BYTES, sha256: "abc", mimeType: "image/jpeg" });

    expect(core.completeMedia).toHaveBeenCalledTimes(1);
    expect(core.completeMedia).toHaveBeenCalledWith({
      objectKey: "media/test/obj",
      uploadId: null,
      parts: [{ partNumber: 1, etag: '"srv-etag"' }],
    });
  });

  it("(d) modo local sin ETag en la respuesta: la etiqueta es el sha256 y el cierre sigue ocurriendo", async () => {
    const server = await localServer("ok-sin-etag");
    servers.push(server);
    const core = coreWithPlan(server.url);
    const deps = { core: core as unknown as HistoryCore, uploader: createFetchUploader(), sleep: async () => undefined, partRetries: 0, retryBaseMs: 1 };

    await uploadMedia(deps, { bytes: BYTES, sha256: "abc123", mimeType: "image/jpeg" });

    expect(core.completeMedia).toHaveBeenCalledWith({
      objectKey: "media/test/obj",
      uploadId: null,
      parts: [{ partNumber: 1, etag: '"abc123"' }],
    });
  });

  it("(c) el valor por defecto es 60 000 ms y la variable de entorno lo sobreescribe", () => {
    delete process.env.GATEWAY_HISTORY_UPLOAD_TIMEOUT_MS;
    expect(loadHistoryConfig().uploadTimeoutMs).toBe(60_000);

    process.env.GATEWAY_HISTORY_UPLOAD_TIMEOUT_MS = "2500";
    expect(loadHistoryConfig().uploadTimeoutMs).toBe(2_500);
  });

  it("(c) un valor inválido o por debajo del mínimo (1000 ms) vuelve al valor por defecto", () => {
    process.env.GATEWAY_HISTORY_UPLOAD_TIMEOUT_MS = "500";
    expect(loadHistoryConfig().uploadTimeoutMs).toBe(60_000);
    process.env.GATEWAY_HISTORY_UPLOAD_TIMEOUT_MS = "abc";
    expect(loadHistoryConfig().uploadTimeoutMs).toBe(60_000);
  });

  it("(c) el corte real usa el valor de la variable: con 1000 ms, la subida colgada se corta en ~1 s", async () => {
    process.env.GATEWAY_HISTORY_UPLOAD_TIMEOUT_MS = "1000";
    const server = await localServer("hang");
    servers.push(server);
    const uploader = createFetchUploader(loadHistoryConfig().uploadTimeoutMs);
    const started = Date.now();

    const error = await uploader.put(server.url, BYTES, "image/jpeg").catch((e: unknown) => e);

    const elapsed = Date.now() - started;
    expect(error).toBeInstanceOf(InfraError);
    expect((error as Error).message).toContain("timeout de subida tras 1000 ms");
    expect(elapsed).toBeGreaterThanOrEqual(900);
    expect(elapsed).toBeLessThan(5_000);
  });
});

describe("descarga de medios: tiempo límite", () => {
  it("una descarga que nunca resuelve vuelve a pendiente con motivo de infraestructura y el carril sigue con el siguiente", async () => {
    const h = makeHarness({ config: { mediaDownloadTimeoutMs: 30 } });
    h.service.captureSync(
      syncBatch({
        messages: [
          waMessage({ id: "COLGADA", message: { imageMessage: { mimetype: "image/jpeg", fileLength: 18 } } }),
          waMessage({ id: "SIGUIENTE", message: { imageMessage: { mimetype: "image/jpeg", fileLength: 18 } } }),
        ],
      }),
    );
    h.net.downloadMedia.mockImplementationOnce(() => new Promise<Buffer>(() => undefined));

    // La primera descarga no vence nunca: el servicio la corta y lo registra como fallo de infraestructura.
    expect(await h.service.processOne(["media"])).toBe("infra");
    const colgada = h.store.itemByKey(`${CONTACT}|COLGADA|msg`);
    expect(colgada?.status).toBe("pending");
    expect(colgada?.attempts).toBe(0);
    expect(colgada?.lastError).toContain("infraestructura");
    expect(colgada?.lastError).toContain("sin respuesta tras 30 ms");

    // El carril no se queda atascado: el siguiente medio se descarga y se publica.
    expect(await h.service.processOne(["media"])).toBe("processed");
    expect(h.store.itemByKey(`${CONTACT}|SIGUIENTE|msg`)?.status).toBe("done");
  });
});

describe("medio antiguo tras la cola", () => {
  it("un medio fuera de retención cuyo timestamp llegó como texto pide el reenvío al teléfono (D1)", async () => {
    const h = makeHarness({ config: { responseTimeoutMs: 200 } });
    // Tras la cola (JSON) el timestamp de WhatsApp (un Long) llega como texto numérico.
    const antiguo = waMessage({
      id: "ANTIGUO",
      seconds: 1_750_000_000 - 90 * 86_400,
      message: { imageMessage: { mimetype: "image/jpeg", fileLength: 18 } },
    });
    (antiguo as unknown as { messageTimestamp: unknown }).messageTimestamp = String(antiguo.messageTimestamp);
    h.net.downloadMedia.mockImplementation(async () => {
      throw Object.assign(new Error("410 Gone"), { output: { statusCode: 410 } });
    });

    h.service.captureSync(syncBatch({ messages: [antiguo] }));
    await h.service.drain();

    expect(h.net.downloadMedia).not.toHaveBeenCalled();
    expect(h.net.requestPlaceholderResend).toHaveBeenCalledTimes(1);
    expect(h.core.posted[h.core.posted.length - 1]?.content).toMatchObject({
      type: "media",
      media: { objectKey: null, unavailableReason: "telefono_no_responde" },
    });
  });
});

describe("medio fuera de la ventana de retención: no se descarga y se pide reenvío (D1)", () => {
  const AHORA_S = 1_750_000_000;
  const DIA_S = 86_400;
  const imagen = (id: string, seconds: number, url?: string) => {
    const m = waMessage({ id, seconds, message: { imageMessage: { mimetype: "image/jpeg", fileLength: 18 } } });
    if (url !== undefined) (m.message!.imageMessage as Record<string, unknown>).url = url;
    return m;
  };

  it("un medio de más de 30 días no llama a descargar aunque la red falle sin código; pide reenvío y, sin respuesta, queda telefono_no_responde", async () => {
    const h = makeHarness();
    h.net.downloadMedia.mockRejectedValue(new Error("fetch failed"));

    h.service.captureSync(syncBatch({ messages: [imagen("VIEJO-RED", AHORA_S - 228 * DIA_S)] }));
    await h.service.drain();

    expect(h.net.downloadMedia).not.toHaveBeenCalled();
    expect(h.net.requestPlaceholderResend).toHaveBeenCalledTimes(1);
    expect(h.core.posted[h.core.posted.length - 1]?.content).toMatchObject({
      type: "media",
      media: { objectKey: null, unavailableReason: "telefono_no_responde" },
    });
    expect(h.store.queueCounts()).toMatchObject({ pending: 0, dead: 0 });
  });

  it("un medio de 228 días con url genérico (web.whatsapp.net) no se descarga; pide reenvío y queda telefono_no_responde", async () => {
    const h = makeHarness();
    h.net.downloadMedia.mockRejectedValue(new Error("fetch failed"));

    h.service.captureSync(syncBatch({ messages: [imagen("VIEJO-GENERICO", AHORA_S - 228 * DIA_S, "https://web.whatsapp.net")] }));
    await h.service.drain();

    expect(h.net.downloadMedia).not.toHaveBeenCalled();
    expect(h.net.requestPlaceholderResend).toHaveBeenCalledTimes(1);
    expect(h.core.posted[h.core.posted.length - 1]?.content).toMatchObject({
      type: "media",
      media: { objectKey: null, unavailableReason: "telefono_no_responde" },
    });
    expect(h.store.queueCounts()).toMatchObject({ pending: 0, dead: 0 });
  });

  it("un medio reciente con fetch failed sigue reintentándose (regresión): no se cierra ni pasa a dead", async () => {
    const h = makeHarness();
    h.net.downloadMedia.mockRejectedValue(new Error("fetch failed"));

    h.service.captureSync(syncBatch({ messages: [imagen("RECIENTE-RED", AHORA_S - 3_600)] }));
    await h.service.drain();

    expect(h.net.downloadMedia).toHaveBeenCalled();
    expect(h.core.posted.some((e) => e.content.type === "media" && e.content.media.unavailableReason === "fuera_de_retencion")).toBe(false);
    expect(h.store.queueCounts()).toMatchObject({ pending: 1, dead: 0 });
  });

  it("un medio reciente con url genérico no se da por sin URL: se intenta descargar (decisión fijada por prueba)", async () => {
    const h = makeHarness();
    h.net.downloadMedia.mockRejectedValue(new Error("fetch failed"));

    h.service.captureSync(syncBatch({ messages: [imagen("RECIENTE-GENERICO", AHORA_S - 3_600, "https://web.whatsapp.net")] }));
    await h.service.drain();

    expect(h.net.downloadMedia).toHaveBeenCalled();
    expect(h.core.posted.some((e) => e.content.type === "media" && e.content.media.unavailableReason === "sin_url_en_historial")).toBe(false);
  });
});

describe("medio que agota sus intentos de red", () => {
  it("pide el reenvío una vez y se publica con causa: nunca queda en dead ni con error_descarga", async () => {
    const h = makeHarness();
    h.service.captureSync(
      syncBatch({ messages: [waMessage({ id: "FALLA", message: { imageMessage: { mimetype: "image/jpeg", fileLength: 18 } } })] }),
    );
    h.net.downloadMedia.mockRejectedValue(new Error("error inesperado"));

    // maxAttempts = 3 en las pruebas: tres fallos de red, luego un reenvío (una vez) y su causa final.
    // Entre turnos pasa un minuto: el reintento con backoff cabe y el reenvío sale antes del tope de 60 min (I-F1).
    for (let intento = 0; intento < 5; intento += 1) {
      await h.service.processOne(["media"]);
      h.advance(60_000);
    }

    expect(h.store.queueCounts().dead).toBe(0);
    expect(h.net.requestPlaceholderResend).toHaveBeenCalledTimes(1);
    const ultimo = h.core.posted[h.core.posted.length - 1];
    expect(ultimo?.content).toMatchObject({ type: "media", media: { objectKey: null, unavailableReason: "telefono_no_responde" } });
  });
});

describe("medio antes de conversación", () => {
  it("un chat cuyo único mensaje es un medio pendiente publica el mensaje antes de descargar el medio", async () => {
    const h = makeHarness();
    h.service.captureSync(
      syncBatch({ messages: [waMessage({ id: "SOLO", message: { imageMessage: { mimetype: "image/jpeg", fileLength: 18 } } })] }),
    );
    let publicadosAntesDeDescargar = -1;
    let medioAntesDeDescargar: unknown = "sin-evento";
    h.net.downloadMedia.mockImplementationOnce(async () => {
      publicadosAntesDeDescargar = h.core.posted.length;
      const primero = h.core.posted[0];
      medioAntesDeDescargar = primero?.content.type === "media" ? primero.content.media.objectKey : "no-es-medio";
      return Buffer.from("contenido de prueba");
    });

    await h.service.drain();

    // El evento del mensaje existe antes de la descarga, con el medio todavía sin objeto (pendiente).
    expect(publicadosAntesDeDescargar).toBe(1);
    expect(medioAntesDeDescargar).toBeNull();
    // Al terminar, el medio completo se publica con la misma clave del proveedor.
    const ultimo = h.core.posted[h.core.posted.length - 1];
    expect(ultimo?.providerMessageId).toBe("SOLO");
    expect(ultimo?.content.type === "media" && ultimo.content.media.objectKey).toBeTruthy();
  });
});

describe("subida de medios: rechazo del almacén", () => {
  it("un PUT rechazado con 422 (contenido distinto del sha256) no se reintenta: un intento y error", async () => {
    const put = vi.fn(async () => {
      throw new Error("PUT de medio rechazado: 422");
    });
    const sleep = vi.fn(async () => undefined);
    const deps = { core: coreWithPlan("http://127.0.0.1:1/objeto") as unknown as HistoryCore, uploader: { put }, sleep, partRetries: 3, retryBaseMs: 1 };

    await expect(uploadMedia(deps, { bytes: BYTES, sha256: "abc", mimeType: "image/jpeg" })).rejects.toThrow("422");

    expect(put).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it("un rechazo de infraestructura (InfraError) sí se reintenta dentro de la subida", async () => {
    const put = vi
      .fn()
      .mockRejectedValueOnce(new InfraError("PUT de medio rechazado: 503"))
      .mockResolvedValueOnce({ etag: '"ok"' });
    const deps = {
      core: coreWithPlan("http://127.0.0.1:1/objeto") as unknown as HistoryCore,
      uploader: { put },
      sleep: async () => undefined,
      partRetries: 3,
      retryBaseMs: 1,
    };

    const resultado = await uploadMedia(deps, { bytes: BYTES, sha256: "abc", mimeType: "image/jpeg" });

    expect(resultado.uploaded).toBe(true);
    expect(put).toHaveBeenCalledTimes(2);
  });
});

describe("medio sin URL en el historial", () => {
  it("una imagen de 'ver una vez' sin url ni clave pide reenvío (D1), sin descargar; sin respuesta queda telefono_no_responde", async () => {
    const h = makeHarness();
    // WhatsApp no envía url, directPath ni mediaKey para este medio en el historial (el evento original ya viene así).
    const sinUrl = waMessage({
      id: "VER-UNA-VEZ",
      sinUrl: true,
      message: { imageMessage: { mimetype: "image/jpeg", fileLength: 18, viewOnce: true } },
    });

    h.service.captureSync(syncBatch({ messages: [sinUrl] }));
    await h.service.drain();

    expect(h.net.downloadMedia).not.toHaveBeenCalled();
    expect(h.net.requestPlaceholderResend).toHaveBeenCalledTimes(1);
    expect(h.store.queueCounts()).toMatchObject({ done: 1, dead: 0, pending: 0 });
    expect(h.core.posted[h.core.posted.length - 1]?.content).toMatchObject({
      type: "media",
      media: { objectKey: null, unavailableReason: "telefono_no_responde" },
    });
  });

  it("un medio envuelto en associatedChildMessage con url sigue descargándose (no es sin url)", async () => {
    const h = makeHarness();
    const envuelto = waMessage({
      id: "ENVUELTO",
      message: {
        associatedChildMessage: {
          message: { imageMessage: { mimetype: "image/jpeg", fileLength: 18, url: "https://cdn.test/x", directPath: "/x", mediaKey: "AAAA" } },
        },
      },
    });

    h.service.captureSync(syncBatch({ messages: [envuelto] }));
    await h.service.drain();

    expect(h.net.downloadMedia).toHaveBeenCalledTimes(1);
    expect(h.core.posted[h.core.posted.length - 1]?.content).toMatchObject({
      type: "media",
      media: { unavailableReason: null, objectKey: expect.any(String) },
    });
  });
});

beforeEach(() => {
  delete process.env.GATEWAY_HISTORY_UPLOAD_TIMEOUT_MS;
});
