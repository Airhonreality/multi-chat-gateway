import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { faseInicial } from "../src/history/medios";
import { HistoryStore } from "../src/history/store";

describe("HistoryStore (cola persistente)", () => {
  let store: HistoryStore;

  beforeEach(() => {
    store = new HistoryStore(":memory:");
  });

  afterEach(() => {
    store.close();
  });

  it("encola una vez por clave natural y no duplica aunque el elemento ya esté hecho", () => {
    expect(store.enqueue("message", "chat|A1|msg", { n: 1 }, 1000)).toBe(true);
    expect(store.enqueue("message", "chat|A1|msg", { n: 2 }, 1000)).toBe(false);

    const item = store.claim(["message"], 1000);
    expect(item).not.toBeNull();
    store.complete(item!.id);

    expect(store.enqueue("message", "chat|A1|msg", { n: 3 }, 2000)).toBe(false);
    expect(store.queueCounts()).toEqual({ pending: 0, running: 0, done: 1, dead: 0, sin_hora: 0 });
  });

  it("variantes distintas del mismo mensaje (edición, revocación) sí se encolan", () => {
    expect(store.enqueue("message", "chat|A1|msg", {}, 1000)).toBe(true);
    expect(store.enqueue("message", "chat|A1|revoke", {}, 1000)).toBe(true);
    expect(store.enqueue("message", "chat|A1|edit:1700", {}, 1000)).toBe(true);
  });

  it("reclama en orden de inserción y respeta el tipo y el instante de reintento", () => {
    store.enqueue("media", "m1", {}, 1000);
    store.enqueue("message", "x1", {}, 1000);
    store.enqueue("message", "x2", {}, 1000);

    const first = store.claim(["message"], 1000);
    expect(first?.naturalKey).toBe("x1");
    expect(first?.attempts).toBe(1);

    // El primero sigue en curso; el siguiente de tipo message es x2.
    expect(store.claim(["message"], 1000)?.naturalKey).toBe("x2");
    expect(store.claim(["message"], 1000)).toBeNull();
    expect(store.claim(["media"], 1000)?.naturalKey).toBe("m1");
  });

  it("reintento con backoff: no se reclama hasta que llega el instante previsto", () => {
    store.enqueue("message", "k", {}, 1000);
    const item = store.claim(["message"], 1000)!;
    store.retryLater(item.id, 5000, "fallo de prueba");

    expect(store.claim(["message"], 4999)).toBeNull();
    const again = store.claim(["message"], 5000);
    expect(again?.attempts).toBe(2);
    expect(again?.lastError).toBe("fallo de prueba");
  });

  it("un elemento reprogramado pasa detrás de los que llevan más tiempo esperando", () => {
    store.enqueue("backfill_chat", "b1", {}, 1000);
    store.enqueue("backfill_chat", "b2", {}, 1000);
    const first = store.claim(["backfill_chat"], 5000)!;
    expect(first.naturalKey).toBe("b1");
    store.requeue(first.id, 7000);
    // b2 esperó desde 1000 y gana el turno; b1 vuelve a ser elegible a 7000.
    expect(store.claim(["backfill_chat"], 7000)?.naturalKey).toBe("b2");
    expect(store.claim(["backfill_chat"], 7000)?.naturalKey).toBe("b1");
  });

  it("release no consume intento; requeue reinicia los intentos", () => {
    store.enqueue("backfill_chat", "b|1", { chatJid: "1" }, 1000);
    const first = store.claim(["backfill_chat"], 1000)!;
    store.release(first.id, 1000, "socket caído");
    const afterRelease = store.claim(["backfill_chat"], 1000)!;
    expect(afterRelease.attempts).toBe(1);

    store.requeue(afterRelease.id, 1000);
    const afterRequeue = store.claim(["backfill_chat"], 1000)!;
    expect(afterRequeue.attempts).toBe(1);
  });

  it("dead deja el elemento fuera de la cola hasta reintento manual", () => {
    store.enqueue("message", "d", {}, 1000);
    const item = store.claim(["message"], 1000)!;
    store.dead(item.id, "agotado");
    expect(store.claim(["message"], 999999)).toBeNull();
    expect(store.queueCounts().dead).toBe(1);

    expect(store.retryDead(2000)).toBe(1);
    const revived = store.claim(["message"], 2000)!;
    expect(revived.attempts).toBe(1);
  });

  it("reanuda tras reinicio: elementos running vuelven a pendiente y el estado persiste en disco", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "history-store-"));
    const file = path.join(dir, "history.sqlite");
    try {
      const first = new HistoryStore(file);
      first.enqueue("message", "p1", { n: 1 }, 1000);
      first.enqueue("message", "p2", { n: 2 }, 1000);
      first.enqueue("backfill_chat", "backfill|c", { chatJid: "c" }, 1000);
      first.ensureChat("c", "individual", "Chat C");
      first.advanceCursor("c", '{"id":"z"}', 500);
      first.addChatImported("c", 4);
      first.claim(["message"], 1000); // queda "running" como si el proceso se hubiera caído
      first.setMeta("pause", '{"paused":true}');
      first.close();

      const second = new HistoryStore(file);
      expect(second.queueCounts()).toEqual({ pending: 2, running: 1, done: 0, dead: 0, sin_hora: 0 });
      expect(second.recoverRunning(2000)).toBe(1);
      expect(second.queueCounts()).toEqual({ pending: 3, running: 0, done: 0, dead: 0, sin_hora: 0 });
      expect(second.getMeta("pause")).toBe('{"paused":true}');
      const chat = second.getChat("c");
      expect(chat).toMatchObject({ displayName: "Chat C", oldestKey: '{"id":"z"}', oldestTs: 500, messagesImported: 4, state: "pending" });
      second.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("el cursor solo retrocede: un mensaje más reciente no lo mueve", () => {
    store.ensureChat("c", "group", null);
    store.advanceCursor("c", '{"id":"old"}', 100);
    store.advanceCursor("c", '{"id":"new"}', 200);
    store.advanceCursor("c", '{"id":"older"}', 50);
    expect(store.getChat("c")).toMatchObject({ oldestKey: '{"id":"older"}', oldestTs: 50 });
  });

  it("guarda el último mensaje del chat (solo sube) y lo migra en bases anteriores sin la columna", () => {
    store.ensureChat("c", "group", null);
    store.advanceNewest("c", 300);
    store.advanceNewest("c", 100);
    expect(store.getChat("c")).toMatchObject({ newestTs: 300 });

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "history-store-"));
    const file = path.join(dir, "history.sqlite");
    try {
      const first = new HistoryStore(file);
      first.ensureChat("c", "individual", null);
      first.close();
      // Base de una versión anterior: sin la columna newest_ts.
      const raw = new DatabaseSync(file);
      raw.exec("ALTER TABLE history_chats DROP COLUMN newest_ts");
      raw.close();
      const second = new HistoryStore(file);
      expect(second.getChat("c")).toMatchObject({ newestTs: null });
      second.advanceNewest("c", 42);
      expect(second.getChat("c")).toMatchObject({ newestTs: 42 });
      second.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("una base anterior sin la columna fase se migra al abrir y la fase de un medio se guarda y se relee", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "history-store-fase-"));
    const file = path.join(dir, "history.sqlite");
    try {
      const first = new HistoryStore(file);
      first.enqueue("media", "c|m1|msg", { x: 1 }, 1000);
      first.close();
      // Base de una versión anterior: sin la columna fase (diseño §2.3).
      const raw = new DatabaseSync(file);
      raw.exec("ALTER TABLE history_queue DROP COLUMN fase");
      raw.close();
      const second = new HistoryStore(file);
      const item = second.claim(["media"], 1000);
      if (item === null) throw new Error("el medio encolado debía reclamarse");
      expect(item).toMatchObject({ naturalKey: "c|m1|msg", fase: null });
      second.guardarFase(item.id, { ...faseInicial(1000), estado: "pidiendo_reenvio", reenvioIntentado: true, detalle: "sin_url_en_historial" });
      expect(second.faseDe(item.id)).toMatchObject({ estado: "pidiendo_reenvio", reenvioIntentado: true, detalle: "sin_url_en_historial" });
      second.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("contadores persistentes y conteo de chats por estado", () => {
    // Contador genérico. Los de medios e importados (messages_imported, media_uploaded, media_unavailable) ya no se
    // incrementan: son COUNT sobre el estado de la cola (I-F6), y se prueban en medios-uniformes.test.ts.
    store.increment("contador_generico", 2);
    store.increment("contador_generico");
    expect(store.counter("contador_generico")).toBe(3);
    expect(store.counter("nunca_usado")).toBe(0);

    store.ensureChat("a", "individual", null);
    store.ensureChat("b", "group", null);
    store.setChatState("b", "complete");
    // pendienteDeRed se añade en la unidad 3a (estado pendiente_de_red, D38): sin chats en ese estado, vale 0.
    expect(store.chatCounts()).toEqual({ total: 2, complete: 1, importing: 0, pending: 1, partial: 0, pendienteDeRed: 0 });
  });

  it("isEmpty es true sin filas en history_chats ni history_queue y false en cuanto hay una", () => {
    expect(store.isEmpty()).toBe(true);
    store.enqueue("message", "chat|A1|msg", { n: 1 }, 1000);
    expect(store.isEmpty()).toBe(false);
    store.ensureChat("c", "group", null);
    store.close();
    store = new HistoryStore(":memory:");
    store.ensureChat("c", "group", null);
    expect(store.isEmpty()).toBe(false);
  });
});
