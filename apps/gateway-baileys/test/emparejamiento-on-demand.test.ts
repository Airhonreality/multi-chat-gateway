import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { emparejarPeticiones, type BloqueOnDemand, type PeticionHistorial } from "../src/history/emparejamiento";
import { HistoryStore } from "../src/history/store";
import { CONTACT, makeHarness, syncBatch, waMessage } from "./helpers";

// Marca del ancla en segundos (D27): dentro del rango de marcas válidas (message-time.ts).
const ANCLA = 1_750_000_000 - 3_600;
const AHORA_S = 1_750_000_000;
const OTRO = "5215500099999@s.whatsapp.net";

/** Petición del pipeline (D38) para el chat dado y su ancla. */
function peticion(chats: readonly string[] = [CONTACT]): PeticionHistorial {
  return { chats, tAncla: ANCLA };
}

/** Bloque ON_DEMAND: su seq de captura y, por cada mensaje, su chat y su marca en segundos (null si no tiene hora válida). */
function bloque(id: string, mensajes: Array<[chat: string, segundos: number | null]>): BloqueOnDemand {
  return { id, mensajes: mensajes.map(([chat, segundos]) => ({ jids: [chat], segundos })) };
}

describe("emparejamiento ON_DEMAND (D38): función pura", () => {
  it("una petición solo se empareja con un bloque ON_DEMAND del mismo chat que contenga mensajes anteriores al ancla", () => {
    const soloOtroChat = bloque("b1", [[OTRO, ANCLA - 100]]);
    const soloPosteriores = bloque("b2", [[CONTACT, ANCLA + 60]]);
    const valido = bloque("b3", [[CONTACT, ANCLA - 100]]);

    expect(emparejarPeticiones([peticion()], [soloOtroChat])).toEqual([{ tipo: "sin_bloque_on_demand" }]);
    expect(emparejarPeticiones([peticion()], [soloPosteriores])).toEqual([{ tipo: "sin_bloque_on_demand" }]);
    expect(emparejarPeticiones([peticion()], [valido])).toEqual([{ tipo: "emparejada", bloque: "b3" }]);
  });

  it("un mismo bloque no responde a dos peticiones", () => {
    const b = bloque("b1", [[CONTACT, ANCLA - 100]]);

    expect(emparejarPeticiones([peticion(), peticion()], [b])).toEqual([
      { tipo: "emparejada", bloque: "b1" },
      { tipo: "sin_bloque_on_demand" },
    ]);
  });

  it("un bloque con algún mensaje posterior al ancla no se empareja, aunque tenga mensajes anteriores", () => {
    const mixto = bloque("b1", [
      [CONTACT, ANCLA - 100],
      [CONTACT, ANCLA + 5],
    ]);

    expect(emparejarPeticiones([peticion()], [mixto])).toEqual([{ tipo: "sin_bloque_on_demand" }]);
  });

  it("un bloque con algún mensaje de otro chat no se empareja", () => {
    const mezclado = bloque("b1", [
      [CONTACT, ANCLA - 100],
      [OTRO, ANCLA - 100],
    ]);

    expect(emparejarPeticiones([peticion()], [mezclado])).toEqual([{ tipo: "sin_bloque_on_demand" }]);
  });

  it("un bloque vacío no se empareja: la respuesta vacía la decide el fin de historial, no el emparejamiento", () => {
    expect(emparejarPeticiones([peticion()], [bloque("b1", [])])).toEqual([{ tipo: "sin_bloque_on_demand" }]);
  });

  it("usa el primer bloque en orden de captura (seq) que cumple", () => {
    const primero = bloque("seq-5", [[CONTACT, ANCLA - 100]]);
    const segundo = bloque("seq-9", [[CONTACT, ANCLA - 300]]);

    expect(emparejarPeticiones([peticion()], [primero, segundo])).toEqual([{ tipo: "emparejada", bloque: "seq-5" }]);
  });

  it("un identificador equivalente del chat (el número de un @lid) cuenta como el mismo chat", () => {
    const PN = "573126314409@s.whatsapp.net";
    const LID = "280293961420929@lid";
    const b: BloqueOnDemand = { id: "b1", mensajes: [{ jids: [PN], segundos: ANCLA - 100 }] };

    expect(emparejarPeticiones([{ chats: [LID, PN], tAncla: ANCLA }], [b])).toEqual([{ tipo: "emparejada", bloque: "b1" }]);
    expect(emparejarPeticiones([{ chats: [LID], tAncla: ANCLA }], [b])).toEqual([{ tipo: "sin_bloque_on_demand" }]);
  });

  it("un mensaje sin marca válida no cuenta como anterior ni como posterior al ancla", () => {
    expect(emparejarPeticiones([peticion()], [bloque("b1", [[CONTACT, null]])])).toEqual([{ tipo: "sin_bloque_on_demand" }]);
    expect(
      emparejarPeticiones(
        [peticion()],
        [
          bloque("b2", [
            [CONTACT, null],
            [CONTACT, ANCLA - 1],
          ]),
        ],
      ),
    ).toEqual([{ tipo: "emparejada", bloque: "b2" }]);
  });

  it("es pura: no modifica sus argumentos y repite el mismo resultado", () => {
    const peticiones = [peticion()];
    const bloques = [bloque("b1", [[CONTACT, ANCLA - 100]])];
    const antes = JSON.stringify({ peticiones, bloques });

    const primera = emparejarPeticiones(peticiones, bloques);

    expect(JSON.stringify({ peticiones, bloques })).toBe(antes);
    expect(emparejarPeticiones(peticiones, bloques)).toEqual(primera);
  });
});

describe("sin bloque ON_DEMAND emparejable: pendiente_de_red, nunca complete", () => {
  it("una respuesta que no empareja deja el chat pendiente_de_red con motivo sin_bloque_on_demand, y no complete", async () => {
    const h = makeHarness();
    h.service.anchorRealtime(waMessage({ id: "ANCLA", seconds: ANCLA, message: { conversation: "hola" } }));
    h.net.fetchOlder.mockImplementation(async () => {
      const sid = "sid-posterior";
      // Mensajes posteriores al ancla: ningún bloque los empareja (D38, regla 3).
      setImmediate(() =>
        h.service.captureSync(
          syncBatch({ messages: [waMessage({ id: "POSTERIOR", seconds: ANCLA + 60, message: { conversation: "luego" } })], onDemandSessionId: sid }),
        ),
      );
      return sid;
    });

    await h.service.drain();

    expect(h.store.getChat(CONTACT)).toMatchObject({ state: "pendiente_de_red", motivo: "sin_bloque_on_demand" });
    expect(h.store.chatCounts().complete).toBe(0);
  });

  it("una respuesta de otro chat no empareja: el chat queda pendiente_de_red y no complete", async () => {
    const h = makeHarness();
    h.service.anchorRealtime(waMessage({ id: "ANCLA", seconds: ANCLA, message: { conversation: "hola" } }));
    h.net.fetchOlder.mockImplementation(async (key: { remoteJid?: string }) => {
      const sid = `sid-${key.remoteJid ?? "x"}`;
      // La respuesta a la petición de CONTACT trae mensajes de OTRO: no es un bloque de este chat (D38, regla 1).
      const mensajes = key.remoteJid === CONTACT ? [waMessage({ id: "DE-OTRO", jid: OTRO, seconds: ANCLA - 100, message: { conversation: "otro" } })] : [];
      setImmediate(() => h.service.captureSync(syncBatch({ messages: mensajes, onDemandSessionId: sid })));
      return sid;
    });

    await h.service.drain();

    expect(h.store.getChat(CONTACT)).toMatchObject({ state: "pendiente_de_red", motivo: "sin_bloque_on_demand" });
    expect(h.store.chatCounts().complete).toBe(0);
  });

  it("al reconectar, un chat pendiente_de_red vuelve a pendiente y reanuda su recorrido hasta completar", async () => {
    const h = makeHarness();
    h.service.anchorRealtime(waMessage({ id: "ANCLA", seconds: ANCLA, message: { conversation: "hola" } }));
    let intento = 0;
    h.net.fetchOlder.mockImplementation(async () => {
      intento += 1;
      const sid = `sid-${intento}`;
      // Primera respuesta: mensajes posteriores al ancla (no empareja). Segunda: vacía, con ancla válida.
      const mensajes = intento === 1 ? [waMessage({ id: "POSTERIOR", seconds: ANCLA + 60, message: { conversation: "luego" } })] : [];
      setImmediate(() => h.service.captureSync(syncBatch({ messages: mensajes, onDemandSessionId: sid })));
      return sid;
    });
    await h.service.drain();
    expect(h.store.getChat(CONTACT)).toMatchObject({ state: "pendiente_de_red" });

    h.service.noteConnected();
    expect(h.store.getChat(CONTACT)).toMatchObject({ state: "pending" });

    await h.service.drain();
    expect(h.store.getChat(CONTACT)).toMatchObject({ state: "complete", motivo: "completo_segun_whatsapp" });
  });
});

describe("estado pendiente_de_red en la tienda del gateway", () => {
  // Carpeta de trabajo de este fichero, bajo ~/.cache/mcg-work (regla del proyecto: nunca /tmp). Se borra solo la carpeta
  // que crea esta prueba.
  const RAIZ = path.join(os.homedir(), ".cache", "mcg-work", "f3u3a-test");
  let carpeta = "";

  beforeAll(() => {
    fs.mkdirSync(RAIZ, { recursive: true });
    carpeta = fs.mkdtempSync(path.join(RAIZ, "run-"));
  });

  afterAll(() => {
    if (carpeta) fs.rmSync(carpeta, { recursive: true, force: true });
  });

  it("una base creada sin ese estado se migra: conserva sus chats y acepta pendiente_de_red con su motivo", () => {
    const file = path.join(carpeta, "historial-antiguo.sqlite");
    // Esquema anterior a esta unidad: el CHECK de history_chats.state no admite pendiente_de_red y no hay columna motivo.
    const antigua = new DatabaseSync(file);
    antigua.exec(`
      CREATE TABLE history_chats (
        jid TEXT PRIMARY KEY,
        kind TEXT NOT NULL CHECK (kind IN ('individual', 'group')),
        display_name TEXT,
        display_name_marca INTEGER,
        oldest_key TEXT,
        oldest_ts INTEGER,
        newest_ts INTEGER,
        state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'importing', 'complete', 'partial')),
        messages_imported INTEGER NOT NULL DEFAULT 0
      );
    `);
    antigua
      .prepare("INSERT INTO history_chats (jid, kind, oldest_key, oldest_ts, state, messages_imported) VALUES (?, 'individual', ?, ?, 'partial', 3)")
      .run(CONTACT, JSON.stringify({ remoteJid: CONTACT, fromMe: false, id: "A1" }), AHORA_S);
    antigua.close();

    const store = new HistoryStore(file);
    // Un partial sin motivo con ancla válida se reevalúa al migrar (unidad 3a2): vuelve a pending para recorrerse.
    // Las filas no cambian: messagesImported y oldestTs se conservan.
    expect(store.getChat(CONTACT)).toMatchObject({ state: "pending", messagesImported: 3, oldestTs: AHORA_S });

    store.setChatState(CONTACT, "pendiente_de_red", "sin_bloque_on_demand");

    expect(store.getChat(CONTACT)).toMatchObject({ state: "pendiente_de_red", motivo: "sin_bloque_on_demand" });
    store.close();
  });
});
