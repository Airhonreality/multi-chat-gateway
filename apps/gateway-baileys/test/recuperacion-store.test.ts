import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { HistoryStore } from "../src/history/store";

/**
 * Carpeta de trabajo de las pruebas de U4 (ver la regla de no usar /tmp: es RAM). Cada prueba crea y borra su subcarpeta.
 */
const RAIZ_PRUEBAS = path.join(os.homedir(), ".cache", "mcg-work", "u4");

describe("HistoryStore: ancla superior del apagón (U4)", () => {
  let dir: string;
  let file: string;

  beforeEach(() => {
    fs.mkdirSync(RAIZ_PRUEBAS, { recursive: true, mode: 0o700 });
    dir = fs.mkdtempSync(path.join(RAIZ_PRUEBAS, "store-"));
    file = path.join(dir, "history.sqlite");
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("una base anterior sin las columnas de ancla superior se migra al abrir sin perder filas", () => {
    const first = new HistoryStore(file);
    first.ensureChat("c-antiguo", "individual", null);
    first.advanceCursor("c-antiguo", JSON.stringify({ remoteJid: "c-antiguo", fromMe: false, id: "M1" }), 1000);
    first.setChatState("c-antiguo", "partial", "cursor_no_avanza");
    first.close();

    const raw = new DatabaseSync(file);
    raw.exec("ALTER TABLE history_chats DROP COLUMN ancla_superior_key");
    raw.exec("ALTER TABLE history_chats DROP COLUMN ancla_superior_ts");
    raw.close();

    const second = new HistoryStore(file);
    const cols = (second as unknown as { db: DatabaseSync }).db.prepare("PRAGMA table_info(history_chats)").all() as Array<{ name: string }>;
    expect(cols.map((c) => c.name)).toEqual(expect.arrayContaining(["ancla_superior_key", "ancla_superior_ts"]));
    expect(second.getChat("c-antiguo")).toMatchObject({
      state: "partial",
      motivo: "cursor_no_avanza",
      oldestTs: 1000,
      anclaSuperiorKey: null,
      anclaSuperiorTs: null,
    });
    second.close();
  });

  it("la reconstrucción de history_chats conserva las anclas superiores guardadas", () => {
    const first = new HistoryStore(file);
    first.ensureChat("c-ancla", "individual", null);
    first.observarAnclaSuperior("c-ancla", JSON.stringify({ remoteJid: "c-ancla", fromMe: false, id: "S1" }), 2000);
    first.close();

    // Base que dispara la reconstrucción: su definición de history_chats no tiene el CHECK de motivo.
    const raw = new DatabaseSync(file);
    const filas = raw.prepare("SELECT ancla_superior_key, ancla_superior_ts FROM history_chats").all() as Array<{
      ancla_superior_key: string | null;
      ancla_superior_ts: number | null;
    }>;
    raw.exec("DROP TABLE history_chats");
    raw.exec(`CREATE TABLE history_chats (
      jid TEXT PRIMARY KEY, kind TEXT NOT NULL, display_name TEXT, display_name_marca INTEGER, oldest_key TEXT,
      oldest_ts INTEGER, newest_ts INTEGER, state TEXT NOT NULL DEFAULT 'pending', messages_imported INTEGER NOT NULL DEFAULT 0,
      motivo TEXT, ancla_superior_key TEXT, ancla_superior_ts INTEGER)`);
    const insertar = raw.prepare(
      "INSERT INTO history_chats (jid, kind, state, messages_imported, ancla_superior_key, ancla_superior_ts) VALUES (?, ?, 'pending', 0, ?, ?)",
    );
    insertar.run("c-ancla", "individual", filas[0]?.ancla_superior_key ?? null, filas[0]?.ancla_superior_ts ?? null);
    raw.close();

    const second = new HistoryStore(file);
    expect(second.getChat("c-ancla")).toMatchObject({ anclaSuperiorTs: 2000, anclaSuperiorKey: expect.stringContaining('"id":"S1"') });
    second.close();
  });

  it("observarAnclaSuperior solo baja: un mensaje más antiguo sustituye a la ancla y uno más reciente no", () => {
    const store = new HistoryStore(file);
    store.ensureChat("c", "individual", null);
    expect(store.observarAnclaSuperior("c", '{"id":"B"}', 2000)).toBe(true);
    expect(store.observarAnclaSuperior("c", '{"id":"C"}', 2500)).toBe(false);
    expect(store.observarAnclaSuperior("c", '{"id":"A"}', 1500)).toBe(true);
    expect(store.getChat("c")).toMatchObject({ anclaSuperiorKey: '{"id":"A"}', anclaSuperiorTs: 1500 });
    store.close();
  });

  it("limpiarAnclasSuperiores borra las anclas de todos los chats y no toca el estado del chat", () => {
    const store = new HistoryStore(file);
    store.ensureChat("c1", "individual", null);
    store.ensureChat("c2", "group", null);
    store.observarAnclaSuperior("c1", '{"id":"X"}', 100);
    store.setChatState("c1", "complete", "completo_segun_whatsapp");
    store.limpiarAnclasSuperiores();
    expect(store.getChat("c1")).toMatchObject({ anclaSuperiorKey: null, anclaSuperiorTs: null, state: "complete" });
    expect(store.allChats().map((c) => c.jid)).toEqual(["c1", "c2"]);
    store.close();
  });
});

describe("HistoryStore: backfill antiguo completo frente a la recuperación (U4, D116)", () => {
  let dir: string;
  let file: string;

  beforeEach(() => {
    fs.mkdirSync(RAIZ_PRUEBAS, { recursive: true, mode: 0o700 });
    dir = fs.mkdtempSync(path.join(RAIZ_PRUEBAS, "completitud-"));
    file = path.join(dir, "history.sqlite");
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("setChatState fija completo_backfill según el estado; setEstadoRecuperacion no lo cambia", () => {
    const store = new HistoryStore(file);
    store.ensureChat("c", "individual", null);
    store.setChatState("c", "complete", "completo_segun_whatsapp");
    expect(store.getChat("c")).toMatchObject({ state: "complete", completoBackfill: true });

    store.setEstadoRecuperacion("c", "partial", "sin_ancla_superior");
    expect(store.getChat("c")).toMatchObject({ state: "partial", motivo: "sin_ancla_superior", completoBackfill: true });

    store.setChatState("c", "partial", "limite_mensajes");
    expect(store.getChat("c")).toMatchObject({ state: "partial", completoBackfill: false });
    store.close();
  });

  it("una base anterior sin completo_backfill se migra: las filas complete lo marcan y las demás no", () => {
    const first = new HistoryStore(file);
    first.ensureChat("c-completo", "individual", null);
    first.setChatState("c-completo", "complete", "completo_segun_whatsapp");
    first.ensureChat("c-parcial", "individual", null);
    first.setChatState("c-parcial", "partial", "limite_mensajes");
    first.close();

    const raw = new DatabaseSync(file);
    raw.exec("ALTER TABLE history_chats DROP COLUMN completo_backfill");
    raw.close();

    const second = new HistoryStore(file);
    expect(second.getChat("c-completo")).toMatchObject({ state: "complete", completoBackfill: true });
    expect(second.getChat("c-parcial")).toMatchObject({ state: "partial", motivo: "limite_mensajes", completoBackfill: false });
    second.close();
  });
});
