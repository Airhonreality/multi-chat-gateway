import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { HistoryStore } from "../src/history/store";
import { encolarBackfillCerrados, leerJidsDeFichero, leerJidsDeTexto } from "../scripts/encolar-backfill";

// Bases de prueba fuera del repo y de /tmp (regla del proyecto): ~/.cache/mcg-work/encolar-backfill-test/<prueba>/.
const RAIZ = path.join(os.homedir(), ".cache", "mcg-work", "encolar-backfill-test");
const AHORA = 1_750_000_000_000;
const ANCLA = 1_750_000_000 - 3_600;

let carpeta = "";
let contador = 0;

beforeAll(() => {
  fs.mkdirSync(RAIZ, { recursive: true });
  carpeta = fs.mkdtempSync(path.join(RAIZ, "run-"));
});

afterAll(() => {
  fs.rmSync(carpeta, { recursive: true, force: true });
});

function nuevaBase(): { file: string; store: HistoryStore } {
  contador += 1;
  const file = path.join(carpeta, `historial-${contador}.sqlite`);
  return { file, store: new HistoryStore(file) };
}

/**
 * Cinco chats de prueba (JIDs ficticios):
 *  A: complete con cursor y sin elemento de backfill  -> elegible (el caso de la regla A)
 *  B: complete sin cursor (nunca tuvo ancla)           -> no elegible
 *  C: complete con cursor y backfill ya hecho          -> no elegible (el recorrido ya corrió)
 *  D: pending con cursor                               -> no elegible (ya está pendiente)
 *  E: no existe en la base                             -> no elegible
 */
function baseDePrueba() {
  const { file, store } = nuevaBase();
  for (const jid of ["a@s.whatsapp.net", "b@s.whatsapp.net", "c@s.whatsapp.net", "d@s.whatsapp.net"]) {
    store.ensureChat(jid, "individual", null);
  }
  store.advanceCursor("a@s.whatsapp.net", '{"id":"A"}', ANCLA);
  store.setChatState("a@s.whatsapp.net", "complete");
  store.setChatState("b@s.whatsapp.net", "complete");
  store.advanceCursor("c@s.whatsapp.net", '{"id":"C"}', ANCLA);
  store.setChatState("c@s.whatsapp.net", "complete");
  store.enqueue("backfill_chat", "backfill|c@s.whatsapp.net", { chatJid: "c@s.whatsapp.net" }, AHORA);
  store.complete(store.claim(["backfill_chat"], AHORA)!.id);
  store.advanceCursor("d@s.whatsapp.net", '{"id":"D"}', ANCLA);
  return { file, store };
}

const JIDS = ["a@s.whatsapp.net", "b@s.whatsapp.net", "c@s.whatsapp.net", "d@s.whatsapp.net", "e@s.whatsapp.net"];

describe("encolar backfill de chats cerrados sin recorrer", () => {
  it("lee un JID por línea: ignora vacías, quita duplicados y rechaza lo que no parece un JID", () => {
    expect(leerJidsDeTexto("a@s.whatsapp.net\n\n b@lid \na@s.whatsapp.net\n")).toEqual(["a@s.whatsapp.net", "b@lid"]);
    expect(() => leerJidsDeTexto("a@s.whatsapp.net\nsin-arroba\n")).toThrow(/línea 2/);
    expect(() => leerJidsDeTexto("\n \n")).toThrow(/no contiene/);
  });

  it("un fichero de JIDs que no existe falla con un mensaje claro", () => {
    expect(() => leerJidsDeFichero(path.join(carpeta, "no-existe.txt"))).toThrow(/no se puede leer --chats/);
  });

  it("con --dry-run cuenta los elegibles y no escribe nada", () => {
    const { file, store } = baseDePrueba();
    store.close();

    const resultado = encolarBackfillCerrados({ file, jids: JIDS, dryRun: true, now: AHORA });

    expect(resultado).toEqual({ dryRun: true, solicitados: 5, elegibles: 1, reabiertos: 0, noElegibles: 4 });
    const tras = new HistoryStore(file);
    expect(tras.getChat("a@s.whatsapp.net")?.state).toBe("complete");
    expect(tras.itemByKey("backfill|a@s.whatsapp.net")).toBeNull();
    tras.close();
  });

  it("reabre solo los chats elegibles: pasan a pendiente con su backfill encolado; el resto no cambia", () => {
    const { file, store } = baseDePrueba();
    store.close();

    const resultado = encolarBackfillCerrados({ file, jids: JIDS, dryRun: false, now: AHORA });

    expect(resultado).toEqual({ dryRun: false, solicitados: 5, elegibles: 1, reabiertos: 1, noElegibles: 4 });
    const tras = new HistoryStore(file);
    expect(tras.getChat("a@s.whatsapp.net")?.state).toBe("pending");
    expect(tras.itemByKey("backfill|a@s.whatsapp.net")).toMatchObject({ kind: "backfill_chat", status: "pending" });
    expect(tras.getChat("b@s.whatsapp.net")?.state).toBe("complete");
    expect(tras.itemByKey("backfill|b@s.whatsapp.net")).toBeNull();
    expect(tras.getChat("c@s.whatsapp.net")?.state).toBe("complete");
    expect(tras.itemByKey("backfill|c@s.whatsapp.net")?.status).toBe("done");
    expect(tras.getChat("d@s.whatsapp.net")?.state).toBe("pending");
    tras.close();
  });

  it("una segunda ejecución no vuelve a encolar lo que ya quedó reabierto", () => {
    const { file, store } = baseDePrueba();
    store.close();
    encolarBackfillCerrados({ file, jids: JIDS, dryRun: false, now: AHORA });

    const segunda = encolarBackfillCerrados({ file, jids: JIDS, dryRun: false, now: AHORA });

    expect(segunda).toMatchObject({ elegibles: 0, reabiertos: 0 });
  });
});
