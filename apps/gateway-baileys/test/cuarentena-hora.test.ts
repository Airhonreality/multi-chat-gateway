import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { BufferJSON, type WAMessage } from "@whiskeysockets/baileys";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { HistoryStore } from "../src/history/store";
import { BASE_SEGUNDOS_PRUEBA, CONTACT, makeHarness, syncBatch, waMessage, type Harness } from "./helpers";

/**
 * Unidad 3b (D71): historial sin hora válida.
 * P1: un mensaje de historial sin hora válida se guarda en la cola con estado `sin_hora` y su WAMessage completo;
 * nunca se fecha con la hora de recepción.
 * P2: un chat con una incidencia de hora sin resolver no puede quedar `complete`; queda `partial` con motivo `hora_invalida`.
 */

const BASE = BASE_SEGUNDOS_PRUEBA;
/** Momento del reloj del harness (makeHarness): en milisegundos. */
const RECEPCION_MS = 1_750_000_000_000;

/** Clave natural de la cuarentena de un mensaje: chat, id y variante sin_hora. */
const clave = (jid: string, id: string) => `${jid}|${id}|sin_hora`;

/** Mensaje entrante con hora válida (segundos), como los del harness de backfill. */
const entrante = (id: string, seconds: number) => waMessage({ id, seconds, message: { conversation: id } });

/** Mensaje de historial con la marca que se pase (0, milisegundos o ausente). El helper waMessage solo acepta segundos. */
function conMarca(id: string, marca: unknown, texto = "sin hora"): WAMessage {
  return { ...waMessage({ id, message: { conversation: texto } }), messageTimestamp: marca } as unknown as WAMessage;
}

/** Responde a la siguiente petición de historial con un lote ON_DEMAND (misma forma que backfill-ancla.test.ts). */
function responder(h: Harness, sid: string, messages: WAMessage[]): void {
  setImmediate(() => h.service.captureSync(syncBatch({ messages, onDemandSessionId: sid })));
}

const marcasInvalidas: Array<[string, unknown]> = [
  ["marca 0", 0],
  ["marca en milisegundos", RECEPCION_MS],
  ["marca ausente", undefined],
];

describe("cuarentena de mensajes de historial sin hora válida (D71, P1)", () => {
  it.each(marcasInvalidas)(
    "%s: queda en cuarentena con estado sin_hora, no llega al núcleo y no mueve el cursor",
    async (_nombre, marca) => {
      const h = makeHarness();
      h.service.captureSync(syncBatch({ messages: [conMarca("S1", marca)], chats: [{ id: CONTACT, name: "Ana" }], isLatest: true }));
      await h.service.drain();

      expect(h.store.queueCounts().sin_hora).toBe(1);
      expect(h.store.itemByKey(clave(CONTACT, "S1"))?.status).toBe("sin_hora");
      expect(h.core.posted).toHaveLength(0);
      expect(h.store.getChat(CONTACT)).toMatchObject({ oldestKey: null, oldestTs: null });
      expect(h.store.counter("messages_imported")).toBe(0);
    },
  );

  it("el WAMessage completo queda en la cola y se recupera tal cual (BufferJSON)", async () => {
    const h = makeHarness();
    const original = conMarca("SRAW", 0, "texto conservado");
    h.service.captureSync(syncBatch({ messages: [original], chats: [{ id: CONTACT, name: "Ana" }], isLatest: true }));
    await h.service.drain();

    const item = h.store.itemByKey(clave(CONTACT, "SRAW"));
    const payload = JSON.parse(item?.payload ?? "{}") as { chatJid?: string; rawJson?: string };
    expect(payload.chatJid).toBe(CONTACT);
    expect(JSON.parse(payload.rawJson ?? "null", BufferJSON.reviver)).toEqual(original);
  });
});

describe("chat con incidencia de hora sin resolver (D71, P2)", () => {
  it("con ancla válida y una respuesta vacía, una incidencia deja el chat partial con motivo hora_invalida y no complete", async () => {
    const h = makeHarness();
    h.service.anchorRealtime(entrante("ANCLA", BASE + 1000));
    h.service.captureSync(syncBatch({ messages: [conMarca("NOHORA", 0)], isLatest: true }));
    h.net.fetchOlder.mockImplementation(async () => {
      responder(h, "sid-vacio", []);
      return "sid-vacio";
    });

    await h.service.drain();

    expect(h.store.getChat(CONTACT)).toMatchObject({ state: "partial", motivo: "hora_invalida" });
  });

  it("una respuesta por debajo del límite con una incidencia no completa el chat y sí importa el mensaje válido", async () => {
    const h = makeHarness();
    h.service.anchorRealtime(entrante("ANCLA", BASE + 1000));
    h.service.captureSync(syncBatch({ messages: [conMarca("NOHORA", 0)], isLatest: true }));
    // Un mensaje con hora: menos que blockSize (TEST_CONFIG = 50), así que es el fin de historial (D3), pero hay incidencia.
    h.net.fetchOlder.mockImplementationOnce(async () => {
      responder(h, "sid-corta", [entrante("ANTIGUO", BASE + 900)]);
      return "sid-corta";
    });
    h.net.fetchOlder.mockImplementation(async () => {
      throw new Error("no debía pedir más historial tras una respuesta por debajo del límite");
    });

    await h.service.drain();

    expect(h.net.fetchOlder).toHaveBeenCalledTimes(1);
    expect(h.store.getChat(CONTACT)).toMatchObject({ state: "partial", motivo: "hora_invalida" });
    expect(h.core.posted.map((e) => e.providerMessageId)).toContain("ANTIGUO");
    expect(h.core.posted.map((e) => e.providerMessageId)).not.toContain("NOHORA");
  });

  it("un chat ya complete que recibe una incidencia nueva pasa a partial con motivo hora_invalida", async () => {
    const h = makeHarness();
    h.service.anchorRealtime(entrante("ANCLA", BASE + 1000));
    h.net.fetchOlder.mockImplementation(async () => {
      responder(h, "sid-vacio", []);
      return "sid-vacio";
    });
    await h.service.drain();
    expect(h.store.getChat(CONTACT)).toMatchObject({ state: "complete" });

    h.service.captureSync(syncBatch({ messages: [conMarca("TARDIO", 0)], isLatest: true }));
    await h.service.drain();

    expect(h.store.getChat(CONTACT)).toMatchObject({ state: "partial", motivo: "hora_invalida" });
  });
});

describe("recuento de la cuarentena en el informe (D71)", () => {
  it("status() muestra cuántos mensajes hay en cuarentena y el total de incidencias de hora", async () => {
    const h = makeHarness();
    h.service.captureSync(
      syncBatch({ messages: [conMarca("I1", 0), conMarca("I2", RECEPCION_MS)], chats: [{ id: CONTACT, name: "Ana" }], isLatest: true }),
    );
    await h.service.drain();

    expect(h.service.status()).toMatchObject({ queueSinHora: 2, incidenciasHoraInvalida: 2 });
  });

  it("el mismo mensaje sin hora capturado dos veces cuenta una incidencia y una sola fila", async () => {
    const h = makeHarness();
    const repetido = conMarca("DUP", 0);
    h.service.captureSync(syncBatch({ messages: [repetido], chats: [{ id: CONTACT, name: "Ana" }] }));
    h.service.captureSync(syncBatch({ messages: [repetido] }));
    await h.service.drain();

    expect(h.service.incidenciasHoraInvalida()).toBe(1);
    expect(h.store.queueCounts().sin_hora).toBe(1);
  });
});

describe("lo que no cambia ni cuenta como incidencia", () => {
  it("una reacción sin hora no es incidencia: el mapper nunca la importaría", async () => {
    const h = makeHarness();
    const reaccion = waMessage({
      id: "R0",
      seconds: 0,
      message: { reactionMessage: { key: { remoteJid: CONTACT, id: "X", fromMe: false }, text: "ok" } },
    });
    h.service.captureSync(syncBatch({ messages: [reaccion], chats: [{ id: CONTACT, name: "Ana" }], isLatest: true }));
    await h.service.drain();

    expect(h.service.incidenciasHoraInvalida()).toBe(0);
    expect(h.store.itemByKey(clave(CONTACT, "R0"))).toBeNull();
  });

  it("una marca válida no pasa por cuarentena", () => {
    const h = makeHarness();
    h.service.captureSync(
      syncBatch({ messages: [waMessage({ id: "V1", seconds: BASE + 1000, message: { conversation: "hola" } })], chats: [{ id: CONTACT, name: "Ana" }] }),
    );

    expect(h.store.itemByKey(`${CONTACT}|V1|msg`)).not.toBeNull();
    expect(h.store.itemByKey(clave(CONTACT, "V1"))).toBeNull();
    expect(h.service.incidenciasHoraInvalida()).toBe(0);
  });

  it("en vivo, una marca inválida sigue con la hora de recepción y sin cuarentena (D69)", async () => {
    const h = makeHarness();
    h.service.captureRealtime(waMessage({ id: "L0", seconds: 0, message: { conversation: "en vivo" } }));
    await h.service.drain();

    expect(h.core.posted).toHaveLength(1);
    expect(h.core.posted[0]?.occurredAt).toBe(new Date(RECEPCION_MS).toISOString());
    expect(h.store.itemByKey(clave(CONTACT, "L0"))).toBeNull();
    expect(h.service.incidenciasHoraInvalida()).toBe(0);
  });

  it("la cuarentena no entra en el índice de reconciliación: ni pendiente ni esperada", async () => {
    const h = makeHarness();
    h.service.captureSync(syncBatch({ messages: [conMarca("IDX", 0)], chats: [{ id: CONTACT, name: "Ana" }], isLatest: true }));
    await h.service.drain();

    expect(h.store.messageIndex().get(CONTACT)).toBeUndefined();
  });

  it("la cuarentena nunca se reclama para enviarla al núcleo", async () => {
    const h = makeHarness();
    h.service.captureSync(syncBatch({ messages: [conMarca("Q1", 0)], chats: [{ id: CONTACT, name: "Ana" }], isLatest: true }));
    await h.service.drain();

    expect(h.store.claim(["message", "media", "backfill_chat"], Number.MAX_SAFE_INTEGER)).toBeNull();
    expect(h.core.posted).toHaveLength(0);
  });
});

/** Esquema de la cola antes de la unidad 3b (el que crea HistoryStore en HEAD, sin el estado sin_hora). */
const COLA_ANTERIOR = `
CREATE TABLE history_queue (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL CHECK (kind IN ('message', 'media', 'backfill_chat')),
  natural_key TEXT NOT NULL UNIQUE,
  payload TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'running', 'done', 'dead')),
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER NOT NULL,
  last_error TEXT,
  created_at INTEGER NOT NULL,
  fase TEXT
);
CREATE INDEX history_queue_due ON history_queue (status, next_attempt_at);
`;

describe("migración de la cola para el estado sin_hora", () => {
  const RAIZ = path.join(os.homedir(), ".cache", "mcg-work", "f3u3b-test");
  let carpeta = "";

  beforeAll(() => {
    fs.mkdirSync(RAIZ, { recursive: true });
    carpeta = fs.mkdtempSync(path.join(RAIZ, "run-"));
  });

  afterAll(() => {
    // Solo borra el directorio que creó esta prueba.
    if (carpeta) fs.rmSync(carpeta, { recursive: true, force: true });
  });

  it("una cola anterior acepta sin_hora tras la migración, conserva sus filas e ids y no reutiliza ids", () => {
    const file = path.join(carpeta, "historial.sqlite");
    const antigua = new DatabaseSync(file);
    antigua.exec(COLA_ANTERIOR);
    antigua.exec(
      "INSERT INTO history_queue (id, kind, natural_key, payload, status, attempts, next_attempt_at, created_at) VALUES (1, 'message', 'a|1|msg', '{}', 'done', 0, 0, 0), (2, 'message', 'a|2|msg', '{}', 'done', 0, 0, 0)",
    );
    antigua.exec("DELETE FROM history_queue WHERE id = 2");
    antigua.close();

    // Al abrir la tienda se aplica la migración. Sin ella, la inserción de sin_hora falla por la CHECK de la base anterior.
    new HistoryStore(file).close();

    const tras = new DatabaseSync(file);
    try {
      tras.exec(
        "INSERT INTO history_queue (kind, natural_key, payload, status, attempts, next_attempt_at, created_at) VALUES ('message', 'c|9|sin_hora', '{}', 'sin_hora', 0, 0, 0)",
      );
      const nueva = tras.prepare("SELECT id FROM history_queue WHERE natural_key = 'c|9|sin_hora'").get() as { id: number } | undefined;
      expect(nueva?.id).toBe(3);
      const conservada = tras.prepare("SELECT natural_key FROM history_queue WHERE id = 1").get();
      expect(conservada).toEqual({ natural_key: "a|1|msg" });
    } finally {
      tras.close();
    }
  });
});
