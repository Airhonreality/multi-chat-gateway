import { createHash } from "node:crypto";
import { rmSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CoreHttpError } from "../src/protocol";
import { CONTACT, GROUP, makeHarness, ORG, syncBatch, waMessage, BASE_SEGUNDOS_PRUEBA } from "./helpers";

/** Error con la forma que Baileys (Boom) da a las respuestas HTTP de WhatsApp. */
function httpError(statusCode: number): Error {
  return Object.assign(new Error(`Bad response ${statusCode}`), { output: { statusCode } });
}

const sha = (text: string) => createHash("sha256").update(text).digest("hex");

describe("HistoryService: captura y cola", () => {
  it("encola texto, saliente, grupo y medio; un mensaje no se encola dos veces aunque llegue dos veces (el medio se publica pendiente y luego resuelto)", async () => {
    const h = makeHarness();
    const batch = [
      waMessage({ id: "A", seconds: BASE_SEGUNDOS_PRUEBA + 1000, message: { conversation: "hola" } }),
      waMessage({ id: "B", seconds: BASE_SEGUNDOS_PRUEBA + 1001, fromMe: true, message: { conversation: "desde el teléfono" } }),
      waMessage({
        id: "C",
        jid: GROUP,
        seconds: BASE_SEGUNDOS_PRUEBA + 1002,
        participant: "5215599999999@s.whatsapp.net",
        pushName: "Pedro",
        message: { imageMessage: { mimetype: "image/jpeg", fileLength: 10 } },
      }),
    ];
    h.service.captureSync(syncBatch({ messages: batch, chats: [{ id: CONTACT, name: "Ana" }, { id: GROUP, name: "Familia" }] }));
    h.service.captureSync(syncBatch({ messages: batch }));
    await h.service.drain();

    const posted = h.core.posted.map((e) => `${e.providerMessageId}:${e.direction}:${e.content.type}`).sort();
    // El medio se publica dos veces: primero pendiente (antes de descargar) y después resuelto.
    expect(posted).toEqual(["A:inbound:text", "B:outbound:text", "C:inbound:media", "C:inbound:media"]);
    const groupEvent = h.core.posted.find((e) => e.providerMessageId === "C");
    expect(groupEvent).toMatchObject({ chatKind: "group", senderDisplayName: "Pedro", chatDisplayName: "Familia" });
    expect(h.store.counter("messages_imported")).toBe(3);
  });

  it("realtime saliente y edición/revocación van como eventos separados del original", async () => {
    const h = makeHarness();
    h.service.captureRealtime(waMessage({ id: "T1", fromMe: true, message: { conversation: "original" } }));
    h.service.captureRealtime(
      waMessage({
        id: "E1",
        fromMe: true,
        seconds: 1_700_000_100,
        message: { protocolMessage: { type: 14, key: { remoteJid: CONTACT, fromMe: true, id: "T1" }, editedMessage: { conversation: "editado" } } },
      }),
    );
    h.service.captureRealtime(
      waMessage({ id: "R1", seconds: 1_700_000_200, message: { protocolMessage: { type: 0, key: { remoteJid: CONTACT, fromMe: false, id: "T1" } } } }),
    );
    await h.service.drain();

    expect(h.core.posted).toHaveLength(3);
    expect(h.core.posted.every((e) => e.origin === "realtime")).toBe(true);
    expect(h.core.posted.filter((e) => e.providerMessageId === "T1")).toHaveLength(3);
    expect(h.core.posted.find((e) => e.editedAt !== null)?.content).toEqual({ type: "text", text: "editado" });
    expect(h.core.posted.find((e) => e.deletedAt !== null)?.providerMessageId).toBe("T1");
  });

  it("con historial desactivado no se captura la sincronización pero sí el realtime", async () => {
    const h = makeHarness({ config: { enabled: false } });
    h.service.captureSync(syncBatch({ messages: [waMessage({ id: "S1", message: { conversation: "x" } })] }));
    h.service.captureRealtime(waMessage({ id: "R1", fromMe: true, message: { conversation: "y" } }));
    await h.service.drain();
    expect(h.core.posted.map((e) => e.providerMessageId)).toEqual(["R1"]);
  });
});

describe("HistoryService: backfill por chat", () => {
  it("un @lid se pide por número si el mapeo es conocido (sin flag), y con su JID si no lo es", async () => {
    const LID = "280293961420929@lid";
    const PN = "573126314409@s.whatsapp.net";
    for (const [resolved, expected] of [
      [PN, PN],
      [null, LID],
    ] as const) {
      const h = makeHarness();
      h.net.resolvePn.mockResolvedValue(resolved);
      h.net.fetchOlder.mockImplementation(async () => {
        setImmediate(() => h.service.captureSync(syncBatch({ messages: [], onDemandSessionId: "sid-lid" })));
        return "sid-lid";
      });
      h.service.captureSync(
        syncBatch({ messages: [waMessage({ id: "L1000", jid: LID, seconds: BASE_SEGUNDOS_PRUEBA + 1000, message: { conversation: "hola" } })], chats: [{ id: LID, name: "Ana" }], isLatest: true }),
      );
      await h.service.drain();

      expect(h.net.resolvePn).toHaveBeenCalledWith(LID);
      expect(h.net.fetchOlder).toHaveBeenCalledTimes(1);
      expect(h.net.fetchOlder.mock.calls[0]?.[0]).toMatchObject({ id: "L1000", remoteJid: expected });
    }
  });

  it("encadena bloques con el cursor hasta una respuesta vacía, y completa el chat", async () => {
    // blockSize 2: una página llena sigue el recorrido y solo la vacía lo cierra (D3).
    const h = makeHarness({ config: { blockSize: 2 } });
    const pages = [
      [waMessage({ id: "M900", seconds: BASE_SEGUNDOS_PRUEBA + 900, message: { conversation: "n900" } }), waMessage({ id: "M800", seconds: BASE_SEGUNDOS_PRUEBA + 800, message: { conversation: "n800" } })],
      [waMessage({ id: "M700", seconds: BASE_SEGUNDOS_PRUEBA + 700, message: { conversation: "n700" } }), waMessage({ id: "M600", seconds: BASE_SEGUNDOS_PRUEBA + 600, message: { conversation: "n600" } })],
      [],
    ];
    const requests: Array<{ id: string | undefined; ts: number }> = [];
    let page = 0;
    h.net.fetchOlder.mockImplementation(async (key: { id?: string }, ts: number) => {
      requests.push({ id: key.id, ts });
      const sid = `sid-${page + 1}`;
      const messages = pages[page] ?? [];
      page += 1;
      // La respuesta llega después de que el backfill espere, como en WhatsApp.
      setImmediate(() => h.service.captureSync(syncBatch({ messages, onDemandSessionId: sid })));
      return sid;
    });

    h.service.captureSync(
      syncBatch({ messages: [waMessage({ id: "M1000", seconds: BASE_SEGUNDOS_PRUEBA + 1000, message: { conversation: "n1000" } })], chats: [{ id: CONTACT, name: "Ana" }], isLatest: true }),
    );
    await h.service.drain();

    expect(requests).toEqual([
      // El cursor se pide en segundos (unidad que espera WhatsApp), no en milisegundos.
      { id: "M1000", ts: BASE_SEGUNDOS_PRUEBA + 1000 },
      { id: "M800", ts: BASE_SEGUNDOS_PRUEBA + 800 },
      { id: "M600", ts: BASE_SEGUNDOS_PRUEBA + 600 },
    ]);
    // Ancla recibida (M1000) y respuesta vacía: complete con motivo completo_segun_whatsapp (D3).
    expect(h.store.getChat(CONTACT)).toMatchObject({ state: "complete", motivo: "completo_segun_whatsapp", messagesImported: 5 });
    expect(h.core.posted.map((e) => e.providerMessageId).sort()).toEqual(["M1000", "M600", "M700", "M800", "M900"]);
    expect(h.service.progress()).toMatchObject({ state: "complete", chatsTotal: 1, chatsComplete: 1, queueDead: 0 });
  });

  it("respuesta ON_DEMAND que llega antes de que el backfill espere también se usa", async () => {
    const h = makeHarness();
    h.net.fetchOlder.mockImplementation(async () => {
      h.service.captureSync(
        syncBatch({ messages: [waMessage({ id: "EARLY", seconds: BASE_SEGUNDOS_PRUEBA + 500, message: { conversation: "antes" } })], onDemandSessionId: "early-1" }),
      );
      return "early-1";
    });
    h.service.captureSync(syncBatch({ messages: [waMessage({ id: "M1000", seconds: BASE_SEGUNDOS_PRUEBA + 1000, message: { conversation: "x" } })], isLatest: true }));
    await h.service.drain();
    expect(h.core.posted.map((e) => e.providerMessageId)).toContain("EARLY");
    expect(h.store.getChat(CONTACT)?.state).toBe("complete");
  });

  it("límite de profundidad por chat: marca parcial sin pedir más", async () => {
    const h = makeHarness({ config: { maxMessagesPerChat: 2 } });
    h.service.captureSync(
      syncBatch({
        messages: [
          waMessage({ id: "P1", seconds: BASE_SEGUNDOS_PRUEBA + 1000, message: { conversation: "a" } }),
          waMessage({ id: "P2", seconds: BASE_SEGUNDOS_PRUEBA + 999, message: { conversation: "b" } }),
        ],
        isLatest: true,
      }),
    );
    await h.service.drain();
    expect(h.net.fetchOlder).not.toHaveBeenCalled();
    expect(h.store.getChat(CONTACT)?.state).toBe("partial");
    expect(h.service.progress().state).toBe("partial");
  });

  it("un chat sin mensajes conocidos no tiene cursor: queda partial por falta de ancla válida, sin pedir nada (DP6, D50)", async () => {
    const h = makeHarness();
    h.service.captureSync(syncBatch({ messages: [], chats: [{ id: CONTACT, name: "Vacío" }], isLatest: true }));
    await h.service.drain();
    expect(h.net.fetchOlder).not.toHaveBeenCalled();
    expect(h.store.getChat(CONTACT)).toMatchObject({ state: "partial", motivo: "sin_ancla_valida" });
  });

  it("sin sincronización de historial (store vacío): un mensaje realtime recibido ancla el chat y encola su backfill", async () => {
    const h = makeHarness();
    h.service.captureRealtime(waMessage({ id: "R1", seconds: BASE_SEGUNDOS_PRUEBA + 1000, message: { conversation: "hola en vivo" } }));

    const chat = h.store.getChat(CONTACT);
    expect(chat?.oldestTs).toBe(BASE_SEGUNDOS_PRUEBA + 1000);
    expect(chat?.oldestKey).not.toBeNull();
    expect(JSON.parse(chat?.oldestKey ?? "{}")).toMatchObject({ id: "R1", fromMe: false });
    expect(h.store.claim(["backfill_chat"], Number.MAX_SAFE_INTEGER)).not.toBeNull();
  });

  it("texto entrante en tiempo real ancla el chat y encola su backfill, sin publicar evento (el núcleo ya lo recibe)", async () => {
    const h = makeHarness();
    h.service.anchorRealtime(waMessage({ id: "T1", seconds: BASE_SEGUNDOS_PRUEBA + 1000, message: { conversation: "hola" } }));
    await h.service.drain();

    expect(h.store.getChat(CONTACT)).toMatchObject({ oldestTs: BASE_SEGUNDOS_PRUEBA + 1000, newestTs: BASE_SEGUNDOS_PRUEBA + 1000 });
    expect(JSON.parse(h.store.getChat(CONTACT)?.oldestKey ?? "{}")).toMatchObject({ id: "T1", fromMe: false });
    expect(h.store.claim(["backfill_chat"], Number.MAX_SAFE_INTEGER)).not.toBeNull();
    expect(h.core.posted).toHaveLength(0);
  });

  it("anchorRealtime ignora mensajes propios: un ancla fromMe da respuestas vacías", () => {
    const h = makeHarness();
    h.service.anchorRealtime(waMessage({ id: "S1", seconds: BASE_SEGUNDOS_PRUEBA + 1000, fromMe: true, message: { conversation: "yo" } }));
    expect(h.store.getChat(CONTACT)?.oldestKey ?? null).toBeNull();
    expect(h.store.claim(["backfill_chat"], Number.MAX_SAFE_INTEGER)).toBeNull();
  });
});

describe("HistoryService: cola de backfill y lotes (atasco T0.7)", () => {
  const JIDS = ["5215500000001@s.whatsapp.net", "5215500000002@s.whatsapp.net", "5215500000003@s.whatsapp.net"];

  /** Sincronización inicial con un mensaje por chat y backfill listo para todos. */
  function seedChats(h: ReturnType<typeof makeHarness>, jids: string[]): void {
    h.service.captureSync(
      syncBatch({
        messages: jids.map((jid, i) => waMessage({ id: `T${i}`, jid, seconds: BASE_SEGUNDOS_PRUEBA + 1000, message: { conversation: "hola" } })),
        chats: jids.map((id) => ({ id, name: null })),
        isLatest: true,
      }),
    );
  }

  it("cada ciclo avanza un chat pendiente: los chats se turnan y no se agota uno antes de empezar el siguiente", async () => {
    const h = makeHarness({ config: { pauseMinMs: 1000, pauseMaxMs: 3000 } });
    seedChats(h, JIDS);
    const asked: string[] = [];
    h.net.fetchOlder.mockImplementation(async (key: { remoteJid?: string }, ts: number) => {
      const jid = key.remoteJid!;
      asked.push(jid);
      const sid = `sid-${asked.length}`;
      // El cursor llega en segundos (D27): la respuesta trae un mensaje 10 s anterior a él.
      h.service.captureSync(
        syncBatch({ messages: [waMessage({ id: `O${asked.length}`, jid, seconds: ts - 10, message: { conversation: "antes" } })], onDemandSessionId: sid }),
      );
      return sid;
    });

    for (let cycle = 0; cycle < 3; cycle += 1) {
      h.advance(3_000);
      await h.service.processOne(["backfill_chat"]);
    }
    expect(asked).toEqual(JIDS);
  });

  it("un chat parcial por fallos se reabre al reconectar y su backfill continúa", async () => {
    const h = makeHarness({ config: { maxAttempts: 1 } });
    seedChats(h, [CONTACT]);
    h.net.fetchOlder.mockImplementationOnce(async () => {
      throw new Error("timeout esperando la respuesta de historial bajo demanda");
    });
    await h.service.processOne(["backfill_chat"]);
    expect(h.store.getChat(CONTACT)?.state).toBe("partial");

    h.service.noteConnected();
    expect(h.store.getChat(CONTACT)?.state).toBe("pending");

    h.net.fetchOlder.mockImplementation(async () => {
      h.service.captureSync(syncBatch({ messages: [], onDemandSessionId: "sid-ok" }));
      return "sid-ok";
    });
    await h.service.processOne(["backfill_chat"]);
    expect(h.store.getChat(CONTACT)?.state).toBe("complete");
    expect(h.service.progress().queueDead).toBe(0);
  });

  it("encola todos los chats pendientes con cursor, no solo los 30 más recientes (40 chats -> 40 elementos)", () => {
    const h = makeHarness();
    const jids = Array.from({ length: 40 }, (_, i) => `5215500010${String(i).padStart(3, "0")}@s.whatsapp.net`);
    seedChats(h, jids);
    let claimed = 0;
    while (h.store.claim(["backfill_chat"], Number.MAX_SAFE_INTEGER) !== null) claimed += 1;
    expect(claimed).toBe(40);
  });

  it("el orden de backfill sigue al último mensaje (más reciente primero), no al mensaje más antiguo", () => {
    const h = makeHarness();
    const X = "5215500020001@s.whatsapp.net";
    const Y = "5215500020002@s.whatsapp.net";
    h.service.captureSync(
      syncBatch({
        messages: [
          waMessage({ id: "X1", jid: X, seconds: BASE_SEGUNDOS_PRUEBA + 5000, message: { conversation: "x" } }),
          waMessage({ id: "Y1", jid: Y, seconds: BASE_SEGUNDOS_PRUEBA + 1000, message: { conversation: "y1" } }),
          waMessage({ id: "Y2", jid: Y, seconds: BASE_SEGUNDOS_PRUEBA + 9000, message: { conversation: "y2" } }),
        ],
        chats: [
          { id: X, name: null },
          { id: Y, name: null },
        ],
        isLatest: true,
      }),
    );
    const first = h.store.claim(["backfill_chat"], Number.MAX_SAFE_INTEGER);
    expect(JSON.parse(first!.payload)).toEqual({ chatJid: Y });
  });

  it("chats pendientes sin mensajes conocidos fuera del límite quedan partial por falta de ancla válida (no quedan pendientes para siempre)", () => {
    const h = makeHarness();
    const jids = Array.from({ length: 40 }, (_, i) => `5215500030${String(i).padStart(3, "0")}@s.whatsapp.net`);
    h.service.captureSync(syncBatch({ messages: [], chats: jids.map((id) => ({ id, name: null })), isLatest: true }));
    expect(h.store.chatsInState("pending")).toHaveLength(0);
    // Sin mensaje recibido con hora válida no hay ancla: partial con su motivo, nunca complete (DP6, D50).
    expect(h.store.chatsInState("complete")).toHaveLength(0);
    expect(h.store.chatsInState("partial")).toHaveLength(40);
    expect(h.store.chatsInState("partial").every((chat) => chat.motivo === "sin_ancla_valida")).toBe(true);
    expect(h.store.claim(["backfill_chat"], Number.MAX_SAFE_INTEGER)).toBeNull();
  });

  it("un ciclo de mensajes reclama y envía varios elementos a la vez, no uno por ciclo", async () => {
    const h = makeHarness();
    for (let i = 0; i < 5; i += 1) {
      h.service.captureRealtime(waMessage({ id: `R${i}`, fromMe: true, message: { conversation: `m${i}` } }));
    }
    await h.service.processBatch(["message"], 5);
    expect(h.core.posted).toHaveLength(5);
    // El chat es nuevo y solo tiene mensajes propios: su cursor es el propio (D3) y encola su backfill, que no es un
    // mensaje y no se procesa aquí. Los cinco mensajes quedan hechos.
    expect(h.store.queueCounts()).toMatchObject({ pending: 1, running: 0, done: 5 });
  });
});

describe("HistoryService: medios", () => {
  /** Reloj de pruebas (helpers.ts) en segundos, menos una hora: un mensaje reciente, dentro de la retención. */
  const CLOCK_SECONDS = 1_750_000_000;
  const imageMessage = () =>
    waMessage({ id: "IMG", seconds: CLOCK_SECONDS - 3600, message: { imageMessage: { mimetype: "image/jpeg", caption: "foto", fileLength: 18 } } });

  it("descarga, calcula sha256, sube en modo direct de una parte y cierra con complete", async () => {
    const h = makeHarness();
    h.service.captureSync(syncBatch({ messages: [imageMessage()] }));
    await h.service.drain();

    const digest = sha("contenido de prueba");
    expect(h.core.planMedia).toHaveBeenCalledWith({ sha256: digest, mimeType: "image/jpeg", fileSize: 19 });
    expect(h.uploader.put).toHaveBeenCalledTimes(1);
    expect(h.core.completeMedia).toHaveBeenCalledWith({
      objectKey: `media/${ORG}/${digest}`,
      uploadId: null,
      parts: [{ partNumber: 1, etag: '"etag-1"' }],
    });
    const event = h.core.posted[h.core.posted.length - 1]!;
    expect(h.core.posted.map((e) => (e.content.type === "media" ? e.content.media.objectKey : null))).toEqual([null, `media/${ORG}/${digest}`]);
    expect(event.content).toMatchObject({ type: "media", media: { sha256: digest, fileSize: 19, objectKey: `media/${ORG}/${digest}`, unavailableReason: null } });
    expect(h.service.progress()).toMatchObject({ mediaUploaded: 1, messagesImported: 1 });
  });

  it("si el núcleo ya tiene el objeto (alreadyStored) no sube bytes", async () => {
    const h = makeHarness();
    const digest = sha("contenido de prueba");
    h.core.planMedia.mockImplementationOnce(async () => ({
      objectKey: `media/${ORG}/${digest}`,
      alreadyStored: true,
      mode: null,
      uploadId: null,
      partSize: null,
      parts: [],
    }));
    h.service.captureSync(syncBatch({ messages: [imageMessage()] }));
    await h.service.drain();
    expect(h.uploader.put).not.toHaveBeenCalled();
    expect(h.core.completeMedia).not.toHaveBeenCalled();
    expect(h.core.posted[h.core.posted.length - 1]!.content).toMatchObject({ type: "media", media: { objectKey: `media/${ORG}/${digest}` } });
    expect(h.service.progress().mediaUploaded).toBe(0);
  });

  it("multipart: trocea en partSize, guarda etags y cierra con el uploadId", async () => {
    const h = makeHarness();
    h.net.downloadMedia.mockImplementation(async () => Buffer.from("0123456789"));
    h.core.planMedia.mockImplementationOnce(async () => ({
      objectKey: `media/${ORG}/x`,
      alreadyStored: false,
      mode: "direct",
      uploadId: "up-1",
      partSize: 4,
      parts: [
        { partNumber: 1, url: "https://s/1", expiresAt: "2030-01-01T00:00:00.000Z" },
        { partNumber: 2, url: "https://s/2", expiresAt: "2030-01-01T00:00:00.000Z" },
        { partNumber: 3, url: "https://s/3", expiresAt: "2030-01-01T00:00:00.000Z" },
      ],
    }));
    let etag = 0;
    h.uploader.put.mockImplementation(async () => ({ etag: `"e${++etag}"` }));

    h.service.captureSync(syncBatch({ messages: [imageMessage()] }));
    await h.service.drain();

    const sizes = h.uploader.put.mock.calls.map((call) => (call[1] as Uint8Array).length);
    expect(sizes).toEqual([4, 4, 2]);
    expect(h.core.completeMedia).toHaveBeenCalledWith({
      objectKey: expect.any(String),
      uploadId: "up-1",
      parts: [
        { partNumber: 1, etag: '"e1"' },
        { partNumber: 2, etag: '"e2"' },
        { partNumber: 3, etag: '"e3"' },
      ],
    });
  });

  it("fallo a mitad de multipart: aborta el uploadId y el elemento se reintenta", async () => {
    const h = makeHarness();
    h.net.downloadMedia.mockImplementation(async () => Buffer.from("0123456789"));
    h.core.planMedia.mockImplementationOnce(async () => ({
      objectKey: `media/${ORG}/x`,
      alreadyStored: false,
      mode: "direct",
      uploadId: "up-2",
      partSize: 5,
      parts: [
        { partNumber: 1, url: "https://s/1", expiresAt: "2030-01-01T00:00:00.000Z" },
        { partNumber: 2, url: "https://s/2", expiresAt: "2030-01-01T00:00:00.000Z" },
      ],
    }));
    h.uploader.put.mockImplementation(async (url: string) => {
      if (url.endsWith("/2")) throw new Error("PUT de medio rechazado: 403");
      return { etag: '"ok"' };
    });

    h.service.captureSync(syncBatch({ messages: [imageMessage()] }));
    await h.service.drain();

    expect(h.core.abortMedia).toHaveBeenCalledWith({ objectKey: `media/${ORG}/x`, uploadId: "up-2" });
    expect(h.core.completeMedia).not.toHaveBeenCalled();
    expect(h.store.queueCounts().pending).toBe(1);
    // Solo se publicó la versión pendiente (sin objeto): la resuelta no llega si la subida falla.
    expect(h.core.posted.map((e) => (e.content.type === "media" ? e.content.media.objectKey : null))).toEqual([null]);
  });

  it("medio caducado: pide reenvío al teléfono y lo descarga cuando llega la versión completa", async () => {
    const h = makeHarness();
    const resent = waMessage({ id: "IMG", message: { imageMessage: { mimetype: "image/jpeg", fileLength: 18 } } });
    h.net.downloadMedia.mockImplementationOnce(async () => {
      throw httpError(410);
    });
    h.net.requestPlaceholderResend.mockImplementation(async () => {
      // El teléfono responde con el mensaje completo por el canal realtime.
      h.service.captureRealtime(resent);
      return "req-resend";
    });

    h.service.captureSync(syncBatch({ messages: [imageMessage()] }));
    await h.service.drain();

    expect(h.net.requestPlaceholderResend).toHaveBeenCalledTimes(1);
    expect(h.core.posted).toHaveLength(2);
    expect(h.core.posted[h.core.posted.length - 1]!.content).toMatchObject({ type: "media", media: { unavailableReason: null, objectKey: expect.any(String) } });
  });

  it("medio fuera de la ventana de retención: pide el reenvío (D1) y, sin respuesta, queda telefono_no_responde", async () => {
    const h = makeHarness({ config: { responseTimeoutMs: 20 } });
    h.net.downloadMedia.mockImplementation(async () => {
      throw httpError(410);
    });
    const old = waMessage({
      id: "OLD",
      seconds: CLOCK_SECONDS - 90 * 86_400,
      message: { imageMessage: { mimetype: "image/jpeg", fileLength: 18 } },
    });

    h.service.captureSync(syncBatch({ messages: [old] }));
    const started = Date.now();
    await h.service.drain();

    expect(Date.now() - started).toBeLessThan(5_000);
    expect(h.net.downloadMedia).not.toHaveBeenCalled();
    expect(h.net.requestPlaceholderResend).toHaveBeenCalledTimes(1);
    expect(h.core.posted[h.core.posted.length - 1]!.content).toMatchObject({ type: "media", media: { objectKey: null, unavailableReason: "telefono_no_responde" } });
    expect(h.service.progress().mediaUnavailable).toBe(1);
  });

  it("medio no recuperable: pide reenvío y, sin respuesta, queda no disponible con motivo, sin error", async () => {
    const h = makeHarness({ config: { responseTimeoutMs: 20 } });
    h.net.downloadMedia.mockImplementation(async () => {
      throw httpError(404);
    });

    h.service.captureSync(syncBatch({ messages: [imageMessage()] }));
    await h.service.drain();

    expect(h.net.requestPlaceholderResend).toHaveBeenCalledTimes(1);
    expect(h.core.posted[h.core.posted.length - 1]!.content).toMatchObject({ type: "media", media: { objectKey: null, unavailableReason: "telefono_no_responde" } });
    expect(h.service.progress().mediaUnavailable).toBe(1);
    expect(h.store.queueCounts()).toEqual({ pending: 0, running: 0, done: 1, dead: 0, sin_hora: 0 });
  });

  it("error de red al descargar se reintenta; no se da el medio por perdido", async () => {
    const h = makeHarness();
    h.net.downloadMedia.mockImplementationOnce(async () => {
      throw new Error("socket hang up");
    });
    h.service.captureSync(syncBatch({ messages: [imageMessage()] }));
    await h.service.drain();
    // Solo la versión pendiente (el mensaje ya aparece en la bandeja); el medio queda para reintentar.
    expect(h.core.posted.map((e) => (e.content.type === "media" ? e.content.media.objectKey : null))).toEqual([null]);
    expect(h.store.queueCounts().pending).toBe(1);

    h.advance(60_000);
    await h.service.drain();
    expect(h.core.posted[h.core.posted.length - 1]!.content).toMatchObject({ type: "media", media: { objectKey: expect.any(String) } });
  });
});

describe("HistoryService: errores, reintentos y límites", () => {
  it("error de infraestructura del núcleo no consume intentos", async () => {
    const h = makeHarness();
    h.core.postHistory.mockRejectedValueOnce(new CoreHttpError(503, "POST", "/api/webhooks/baileys-gateway"));
    h.service.captureRealtime(waMessage({ id: "R", fromMe: true, message: { conversation: "x" } }));
    await h.service.drain();
    // Pendientes: el mensaje (503 del núcleo) y el backfill de su chat nuevo, que tiene cursor propio (D3).
    expect(h.store.queueCounts().pending).toBe(2);
    h.advance(60_000);
    await h.service.drain();
    expect(h.core.posted.map((e) => e.providerMessageId)).toEqual(["R"]);
  });

  it("error de petición (400) reintenta con backoff y pasa a dead tras maxAttempts", async () => {
    const h = makeHarness({ config: { maxAttempts: 3 } });
    h.core.postHistory.mockRejectedValue(new CoreHttpError(400, "POST", "/api/webhooks/baileys-gateway"));
    h.service.captureRealtime(waMessage({ id: "BAD", fromMe: true, message: { conversation: "x" } }));

    for (let i = 0; i < 3; i += 1) {
      h.advance(10_000_000);
      await h.service.processOne(["message"]);
    }
    // El mensaje queda dead; el backfill de su chat nuevo (cursor propio, D3) sigue pendiente y no es un mensaje.
    expect(h.store.queueCounts().dead).toBe(1);
    expect(h.store.queueCounts().pending).toBe(1);
    expect(h.service.progress().queueDead).toBe(1);

    h.core.postHistory.mockImplementation(async (event) => {
      h.core.posted.push(event);
    });
    await h.service.control({ action: "retry_failed" });
    await h.service.drain();
    expect(h.core.posted.map((e) => e.providerMessageId)).toEqual(["BAD"]);
  });

  it("el backoff crece exponencialmente y tiene tope", () => {
    const h = makeHarness({ config: { backoffBaseMs: 1000, backoffMaxMs: 5000 } });
    expect(h.service.backoffFor(1)).toBe(1000);
    expect(h.service.backoffFor(2)).toBe(2000);
    expect(h.service.backoffFor(3)).toBe(4000);
    expect(h.service.backoffFor(4)).toBe(5000);
  });

  it("la pausa entre bloques cae dentro del rango configurado", () => {
    const h = makeHarness({ config: { pauseMinMs: 1000, pauseMaxMs: 3000 } });
    expect(h.service.pauseDelay()).toBe(2000);
  });

  it("429 de WhatsApp en el backfill: pausa automática con motivo y no gasta intentos", async () => {
    const h = makeHarness();
    h.net.fetchOlder.mockImplementation(async () => {
      throw httpError(429);
    });
    h.service.captureSync(syncBatch({ messages: [waMessage({ id: "M1", seconds: BASE_SEGUNDOS_PRUEBA + 1000, message: { conversation: "x" } })], isLatest: true }));
    await h.service.drain();

    const status = h.service.status();
    expect(status).toMatchObject({ paused: true, auto: true, state: "paused" });
    expect(status.reason).toMatch(/429/);
    // El mensaje de la primera sincronización sí se importó; el backfill quedó parado.
    expect(h.core.posted.map((e) => e.providerMessageId)).toEqual(["M1"]);
    const backfill = h.store.claim(["backfill_chat"], Number.MAX_SAFE_INTEGER);
    expect(backfill?.attempts).toBe(1);
  });

  it("desconexiones repetidas disparan la pausa automática; la reanudación es manual", () => {
    const h = makeHarness({ config: { disconnectLimit: 3 } });
    h.service.noteDisconnect();
    h.service.noteDisconnect();
    expect(h.service.status().paused).toBe(false);
    h.service.noteDisconnect();
    expect(h.service.status()).toMatchObject({ paused: true, auto: true });
    expect(h.service.status().reason).toMatch(/desconexiones/);

    return h.service.control({ action: "resume" }).then(() => {
      expect(h.service.status()).toMatchObject({ paused: false, reason: null, auto: false });
    });
  });

  it("noteConnected reanuda solo la pausa automática; la pausa del operador se mantiene", async () => {
    const h = makeHarness({ config: { disconnectLimit: 1 } });
    h.service.noteDisconnect();
    expect(h.service.status()).toMatchObject({ paused: true, auto: true });
    h.service.noteConnected();
    expect(h.service.status()).toMatchObject({ paused: false, auto: false, reason: null });

    await h.service.control({ action: "pause" });
    h.service.noteConnected();
    expect(h.service.status()).toMatchObject({ paused: true, auto: false });
  });

  it("una pausa automática persistida se reanuda al reconectar tras reiniciar el proceso", () => {
    const file = `${process.env.TMPDIR ?? "/tmp"}/hist-${Date.now()}-${Math.random()}.sqlite`;
    const first = makeHarness({ config: { disconnectLimit: 1 }, file });
    first.service.noteDisconnect();
    first.store.close();
    const second = makeHarness({ file });
    expect(second.service.status()).toMatchObject({ paused: true, auto: true });
    second.service.noteConnected();
    expect(second.service.status()).toMatchObject({ paused: false });
    second.store.close();
    rmSync(file, { force: true });
  });

  it("pausa del operador: estado paused, no automática", async () => {
    const h = makeHarness();
    await h.service.control({ action: "pause" });
    expect(h.service.status()).toMatchObject({ state: "paused", paused: true, auto: false, reason: null });
  });

  it("progreso: importando mientras la sincronización no ha terminado", () => {
    const h = makeHarness();
    h.service.captureSync(syncBatch({ messages: [waMessage({ id: "X", message: { conversation: "x" } })] }));
    expect(h.service.progress().state).toBe("importing");
  });

  it("progreso se publica al núcleo con la forma del contrato", async () => {
    const h = makeHarness();
    await h.service.pushProgress();
    expect(h.core.postProgress).toHaveBeenCalledTimes(1);
    expect(Object.keys(h.core.progress[0]!).sort()).toEqual(
      ["chatsComplete", "chatsTotal", "mediaUnavailable", "mediaUploaded", "messagesImported", "queueDead", "queuePending", "state", "updatedAt"].sort(),
    );
  });
});

describe("HistoryService: lanes en marcha", () => {
  it("con start(), los lanes procesan la cola; la pausa frena la importación y reanudar la retoma", async () => {
    const h = makeHarness({ realSleep: true });
    h.service.start();
    try {
      h.service.captureRealtime(waMessage({ id: "L1", fromMe: true, message: { conversation: "uno" } }));
      await waitFor(() => h.core.posted.length === 1);
      expect(h.core.posted.map((e) => e.providerMessageId)).toEqual(["L1"]);

      // D140: con la importación pausada, el tiempo real sigue llegando a la base; el historial espera.
      await h.service.control({ action: "pause" });
      h.service.captureSync(syncBatch({ messages: [waMessage({ id: "H2", message: { conversation: "dos" } })] }));
      h.service.captureRealtime(waMessage({ id: "L2", fromMe: true, message: { conversation: "dos en vivo" } }));
      await waitFor(() => h.core.posted.length === 2);
      expect(h.core.posted.map((e) => e.providerMessageId)).toEqual(["L1", "L2"]);
      expect(h.store.itemByKey(`${CONTACT}|H2|msg`)?.status).toBe("pending");

      await h.service.control({ action: "resume" });
      await waitFor(() => h.core.posted.length === 3);
      expect(h.core.posted.map((e) => e.providerMessageId)).toEqual(["L1", "L2", "H2"]);
    } finally {
      h.service.stop();
    }
  });
});

async function waitFor(condition: () => boolean, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error("tiempo agotado esperando la condición");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}
