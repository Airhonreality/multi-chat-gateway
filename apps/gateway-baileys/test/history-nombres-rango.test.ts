import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ContactName } from "../src/history/contact-names";
import { HistoryStore } from "../src/history/store";
import { CONTACT, makeHarness, syncBatch, waMessage } from "./helpers";

/**
 * Unidad 2b (DP2): los nombres de la tienda llevan rango y marca. Agenda (3) > nombre de chat (2) > pushName (1); en el
 * mismo rango gana la marca más reciente; el notify del historial cuenta como pushName. Un heredado sin rango cuenta 0.
 */

/** Reloj por defecto de makeHarness: la marca de un evento sin tiempo propio es el momento de recepción. */
const RELOJ = 1_750_000_000_000;

/** Cada observación lleva su marca de evento (unidad 2d): la tienda la guarda tal cual. */
const agenda = (name: string, marca: number): ContactName => ({ jid: CONTACT, name, source: "address_book", marca });
const pushName = (name: string, marca: number): ContactName => ({ jid: CONTACT, name, source: "push_name", marca });

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(path.join(process.env.TMPDIR ?? tmpdir(), "f3u2b-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** Base con el esquema anterior a la unidad 2b (sin rango, sin marca), con filas de nombres. */
function crearBaseAnterior(archivo: string): void {
  const db = new DatabaseSync(archivo);
  db.exec(`
    CREATE TABLE history_names (
      jid TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      source TEXT NOT NULL CHECK (source IN ('address_book', 'push_name')),
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE history_chats (
      jid TEXT PRIMARY KEY,
      kind TEXT NOT NULL CHECK (kind IN ('individual', 'group')),
      display_name TEXT,
      oldest_key TEXT,
      oldest_ts INTEGER,
      newest_ts INTEGER,
      state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'importing', 'complete', 'partial')),
      messages_imported INTEGER NOT NULL DEFAULT 0
    );
  `);
  db.prepare("INSERT INTO history_names (jid, name, source, updated_at) VALUES (?, ?, ?, ?)").run(CONTACT, "Ana García", "address_book", 1);
  db.close();
}

function columnas(archivo: string, tabla: string): string[] {
  const db = new DatabaseSync(archivo);
  const filas = db.prepare(`PRAGMA table_info(${tabla})`).all() as { name: string }[];
  db.close();
  return filas.map((fila) => fila.name);
}

describe("history_names: la regla por rango y marca (DP2, unidad 2b)", () => {
  it("[agenda, pushName] y [pushName, agenda] dan la agenda", () => {
    const uno = new HistoryStore(":memory:");
    uno.upsertNames([agenda("Ana García", 1)], 1);
    uno.upsertNames([pushName("Ana", 2)], 2);
    const dos = new HistoryStore(":memory:");
    dos.upsertNames([pushName("Ana", 2)], 2);
    dos.upsertNames([agenda("Ana García", 1)], 1);

    expect(uno.getName(CONTACT)?.name).toBe("Ana García");
    expect(dos.getName(CONTACT)?.name).toBe("Ana García");
  });

  it("dos pushName: gana la marca más reciente en ambos órdenes, aunque llegue antes", () => {
    const uno = new HistoryStore(":memory:");
    uno.upsertNames([pushName("Ana", 10)], 10);
    uno.upsertNames([pushName("Ana Pérez", 20)], 20);
    const dos = new HistoryStore(":memory:");
    dos.upsertNames([pushName("Ana Pérez", 20)], 20);
    dos.upsertNames([pushName("Ana", 10)], 10);

    expect(uno.getName(CONTACT)?.name).toBe("Ana Pérez");
    expect(dos.getName(CONTACT)?.name).toBe("Ana Pérez");
  });

  it("getName devuelve rango y marca; el notify del historial es un pushName de rango 1", () => {
    const store = new HistoryStore(":memory:");
    store.upsertNames([pushName("Ana", 42)], 42);

    expect(store.getName(CONTACT)).toEqual({ name: "Ana", source: "push_name", rango: 1, marca: 42 });
  });

  it("un heredado sin rango (fila anterior a la migración) cede ante un pushName, aunque sea de agenda", () => {
    const archivo = path.join(dir, "anterior.sqlite");
    crearBaseAnterior(archivo);
    const store = new HistoryStore(archivo);
    store.upsertNames([pushName("Ana", 5)], 5);

    expect(store.getName(CONTACT)?.name).toBe("Ana");
    store.close();
  });

  it("una base anterior se abre con las columnas nuevas y conserva sus nombres", () => {
    const archivo = path.join(dir, "anterior.sqlite");
    crearBaseAnterior(archivo);
    const store = new HistoryStore(archivo);

    expect(columnas(archivo, "history_names")).toEqual(expect.arrayContaining(["rango", "marca"]));
    expect(columnas(archivo, "history_chats")).toContain("display_name_marca");
    expect(store.getName(CONTACT)?.name).toBe("Ana García");
    store.close();
  });
});

describe("history_chats: el nombre de chat gana por marca (DP2, unidad 2b)", () => {
  it("ensureChat: la marca más reciente gana en ambos órdenes, y la tienda guarda su marca", () => {
    const uno = new HistoryStore(":memory:");
    uno.ensureChat(CONTACT, "individual", "Ana", 10);
    uno.ensureChat(CONTACT, "individual", "Ana Pérez", 20);
    const dos = new HistoryStore(":memory:");
    dos.ensureChat(CONTACT, "individual", "Ana Pérez", 20);
    dos.ensureChat(CONTACT, "individual", "Ana", 10);

    expect(uno.getChat(CONTACT)?.displayName).toBe("Ana Pérez");
    expect(dos.getChat(CONTACT)?.displayName).toBe("Ana Pérez");
    expect(dos.getChat(CONTACT)?.displayNameMarca).toBe(20);
  });
});

describe("HistoryService: el nombre de chat sale con rango 2 y con la marca del evento (DP2, unidad 2b)", () => {
  // Tiempo del mensaje, distinto del reloj de recepción (RELOJ): así la marca del evento no se confunde con la de recepción.
  const SEGUNDOS_EVENTO = 1_750_000_060;

  it("un nombre de chat del historial llega al núcleo con rango 2 y la marca del evento, no la de recepción", async () => {
    const h = makeHarness();
    h.service.captureSync(
      syncBatch({
        chats: [{ id: CONTACT, name: "Ana chat" }],
        messages: [waMessage({ id: "C1", seconds: SEGUNDOS_EVENTO, message: { conversation: "hola" } })],
      }),
    );
    await h.service.drain();

    expect(h.core.posted.find((e) => e.providerMessageId === "C1")).toMatchObject({
      chatDisplayName: "Ana chat",
      chatDisplayNameRango: 2,
      chatDisplayNameMarca: SEGUNDOS_EVENTO * 1000,
    });
  });

  it("un evento de historial sin hora válida no se importa ni se fecha: cuenta como incidencia (D69)", async () => {
    const h = makeHarness();
    h.service.captureSync(
      syncBatch({
        chats: [{ id: CONTACT, name: "Ana chat" }],
        messages: [waMessage({ id: "C2", seconds: 0, message: { conversation: "hola" } })],
      }),
    );
    await h.service.drain();

    expect(h.core.posted.find((e) => e.providerMessageId === "C2")).toBeUndefined();
    expect(h.service.incidenciasHoraInvalida()).toBe(1);
  });

  it("la lista de chats, que no trae tiempo, marca su nombre con la hora de recepción (D64)", async () => {
    const h = makeHarness();
    h.service.captureSync(syncBatch({ chats: [{ id: CONTACT, name: "Ana chat" }], messages: [] }));
    await h.service.drain();

    expect(h.store.getChat(CONTACT)).toMatchObject({ displayName: "Ana chat", displayNameMarca: RELOJ });
  });
});
