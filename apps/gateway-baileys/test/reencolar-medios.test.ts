import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { HistoryStore } from "../src/history/store";
import {
  DESDE_POR_DEFECTO,
  leerArgumentos,
  leerIdsDeFichero,
  leerIdsDeTexto,
  reencolarMedios,
  reencolarMediosPorIds,
} from "../scripts/reencolar-medios";
import { makeHarness, syncBatch, waMessage } from "./helpers";

// Bases de prueba fuera del repo y de /tmp (regla del proyecto): ~/.cache/mcg-work/reencolar-test/<prueba>/.
const RAIZ = path.join(os.homedir(), ".cache", "mcg-work", "reencolar-test");
const AHORA = 1_750_000_000_000;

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

/** Encola y deja el elemento en `estado` usando solo métodos de la cola. */
function encolar(store: HistoryStore, kind: "message" | "media", clave: string, estado: "pending" | "done" | "dead"): number {
  store.enqueue(kind, clave, { event: { providerMessageId: clave } }, AHORA);
  const id = store.itemByKey(clave)!.id;
  if (estado === "pending") return id;
  const reclamado = store.claim([kind], AHORA);
  expect(reclamado?.id).toBe(id);
  if (estado === "done") store.complete(id);
  else store.dead(id, "fallo simulado");
  return id;
}

/**
 * Base con siete elementos. El umbral de las pruebas es 3:
 *  1 media done, 2 media done (ambas < umbral); 3 media done, 4 media done (>= umbral, se reencolan);
 *  5 mensaje done >= umbral (no es medio); 6 media dead >= umbral (no está hecho); 7 media pending.
 */
function baseDePrueba() {
  const { file, store } = nuevaBase();
  encolar(store, "media", "m1|msg", "done");
  encolar(store, "media", "m2|msg", "done");
  encolar(store, "media", "m3|msg", "done");
  encolar(store, "media", "m4|msg", "done");
  encolar(store, "message", "t5|msg", "done");
  encolar(store, "media", "m6|msg", "dead");
  encolar(store, "media", "m7|msg", "pending");
  return { file, store };
}

describe("reencolar medios hechos", () => {
  it("el umbral por defecto es 6597", () => {
    expect(DESDE_POR_DEFECTO).toBe(6597);
    expect(leerArgumentos(["--db", "/x/history.sqlite"])).toEqual({
      file: path.resolve("/x/history.sqlite"),
      desde: 6597,
      dryRun: false,
    });
  });

  it("lee --db, --desde y --dry-run, y rechaza un uso incorrecto", () => {
    expect(leerArgumentos(["--db", "/x/h.sqlite", "--desde", "10", "--dry-run"])).toEqual({
      file: path.resolve("/x/h.sqlite"),
      desde: 10,
      dryRun: true,
    });
    expect(() => leerArgumentos([])).toThrow(/--db/);
    expect(() => leerArgumentos(["--db", "/x/h.sqlite", "--desde", "abc"])).toThrow(/--desde/);
    expect(() => leerArgumentos(["--db", "/x/h.sqlite", "--otra"])).toThrow(/--otra/);
  });

  it("los medios hechos con id >= umbral pasan a pending; los anteriores no cambian", () => {
    const { file, store } = baseDePrueba();
    store.close();

    const resultado = reencolarMedios({ file, desde: 3, dryRun: false, now: AHORA + 1_000 });

    const tras = new HistoryStore(file);
    expect(tras.itemByKey("m1|msg")?.status).toBe("done");
    expect(tras.itemByKey("m2|msg")?.status).toBe("done");
    expect(tras.itemByKey("m3|msg")).toMatchObject({ status: "pending", attempts: 0, lastError: null, nextAttemptAt: AHORA + 1_000 });
    expect(tras.itemByKey("m4|msg")?.status).toBe("pending");
    // Solo medios hechos: el mensaje hecho, el medio fallido y el pendiente no se tocan.
    expect(tras.itemByKey("t5|msg")?.status).toBe("done");
    expect(tras.itemByKey("m6|msg")?.status).toBe("dead");
    expect(tras.itemByKey("m7|msg")?.status).toBe("pending");
    tras.close();

    expect(resultado).toEqual({
      dryRun: false,
      desde: 3,
      candidatos: 2,
      reencolados: 2,
      pendientesAntes: 1,
      pendientesDespues: 3,
    });
  });

  it("una ruta que no existe falla sin crear una base vacía", () => {
    const file = path.join(carpeta, "no-existe.sqlite");
    expect(() => reencolarMedios({ file, desde: 3, dryRun: false })).toThrow(/no existe la base/);
    expect(fs.existsSync(file)).toBe(false);
  });

  it("con --dry-run cuenta los candidatos y no escribe nada", () => {
    const { file, store } = baseDePrueba();
    store.close();
    const antes = new HistoryStore(file);
    const estadoAntes = [1, 2, 3, 4, 5, 6, 7].map((id) => antes.itemByKey(`${id === 5 ? "t" : "m"}${id}|msg`)?.status);
    antes.close();

    const resultado = reencolarMedios({ file, desde: 3, dryRun: true, now: AHORA + 1_000 });

    const tras = new HistoryStore(file);
    const estadoTras = [1, 2, 3, 4, 5, 6, 7].map((id) => tras.itemByKey(`${id === 5 ? "t" : "m"}${id}|msg`)?.status);
    const filas = tras.itemByKey("m3|msg");
    tras.close();

    expect(resultado).toEqual({
      dryRun: true,
      desde: 3,
      candidatos: 2,
      reencolados: 0,
      pendientesAntes: 1,
      pendientesDespues: 1,
    });
    expect(estadoTras).toEqual(estadoAntes);
    expect(filas).toMatchObject({ status: "done", nextAttemptAt: AHORA });
  });
});

describe("reencolar por lista de ids (--ids)", () => {
  it("lee una id por línea: ignora líneas vacías, quita duplicados y rechaza lo que no es entero positivo", () => {
    expect(leerIdsDeTexto("788\n\n2292\n788\n  15927  \n")).toEqual([788, 2292, 15927]);
    expect(() => leerIdsDeTexto("12\nabc\n")).toThrow(/línea 2/);
    expect(() => leerIdsDeTexto("0\n")).toThrow(/línea 1/);
    expect(() => leerIdsDeTexto("\n  \n")).toThrow(/no contiene ids/);
  });

  it("--ids toma la ruta del fichero y no se combina con --desde", () => {
    expect(leerArgumentos(["--db", "/x/h.sqlite", "--ids", "/x/ids.txt", "--dry-run"])).toEqual({
      file: path.resolve("/x/h.sqlite"),
      desde: 6597,
      dryRun: true,
      idsFile: path.resolve("/x/ids.txt"),
    });
    expect(() => leerArgumentos(["--db", "/x/h.sqlite", "--ids", "/x/ids.txt", "--desde", "10"])).toThrow(/--ids/);
  });

  it("un fichero de ids que no existe falla con un mensaje claro", () => {
    expect(() => leerIdsDeFichero(path.join(carpeta, "no-existe.txt"))).toThrow(/no se puede leer --ids/);
  });

  it("reencola solo medios done o dead con esas ids; lo demás no cambia y se informa", () => {
    const { file, store } = nuevaBase();
    // Los pendientes van al final: encolar() reclama el siguiente pendiente de su tipo, y no debe robar a otro elemento.
    encolar(store, "media", "a|msg", "done"); // id 1: elegible
    encolar(store, "media", "b|msg", "dead"); // id 2: elegible
    encolar(store, "message", "c|msg", "done"); // id 3: es un mensaje, no un medio
    encolar(store, "media", "e|msg", "done"); // id 4: no está en la lista
    encolar(store, "media", "d|msg", "pending"); // id 5: no está hecho
    store.close();

    const resultado = reencolarMediosPorIds({ file, ids: [1, 2, 3, 5, 999], dryRun: false, now: AHORA + 1_000 });

    const tras = new HistoryStore(file);
    expect(tras.itemByKey("a|msg")).toMatchObject({ status: "pending", attempts: 0, lastError: null, nextAttemptAt: AHORA + 1_000 });
    expect(tras.itemByKey("b|msg")).toMatchObject({ status: "pending", attempts: 0, lastError: null });
    expect(tras.itemByKey("c|msg")?.status).toBe("done");
    expect(tras.itemByKey("d|msg")?.status).toBe("pending");
    expect(tras.itemByKey("e|msg")?.status).toBe("done");
    tras.close();

    expect(resultado).toEqual({
      dryRun: false,
      solicitados: 5,
      elegibles: 2,
      reencolados: 2,
      noElegibles: [3, 5, 999],
      pendientesAntes: 1,
      pendientesDespues: 3,
    });
  });

  it("una lista mayor que un lote (más de 500 ids) no pierde ninguna", () => {
    const { file, store } = nuevaBase();
    const ids: number[] = [];
    for (let n = 1; n <= 1_200; n += 1) {
      ids.push(encolar(store, "media", `lote-${n}|msg`, "done"));
    }
    store.close();

    const resultado = reencolarMediosPorIds({ file, ids, dryRun: false, now: AHORA + 1_000 });

    expect(resultado).toMatchObject({ solicitados: 1_200, elegibles: 1_200, reencolados: 1_200, noElegibles: [] });
    expect(resultado.pendientesDespues).toBe(1_200);
  });

  it("con --dry-run cuenta los elegibles y no escribe nada", () => {
    const { file, store } = nuevaBase();
    encolar(store, "media", "a|msg", "done");
    encolar(store, "media", "b|msg", "dead");
    encolar(store, "message", "c|msg", "done");
    encolar(store, "media", "e|msg", "done");
    encolar(store, "media", "d|msg", "pending");
    store.close();

    const resultado = reencolarMediosPorIds({ file, ids: [1, 2, 3, 5, 999], dryRun: true, now: AHORA + 1_000 });

    const tras = new HistoryStore(file);
    expect(["a|msg", "b|msg", "c|msg", "d|msg", "e|msg"].map((k) => tras.itemByKey(k)?.status)).toEqual([
      "done",
      "dead",
      "done",
      "pending",
      "done",
    ]);
    tras.close();
    expect(resultado).toEqual({
      dryRun: true,
      solicitados: 5,
      elegibles: 2,
      reencolados: 0,
      noElegibles: [3, 5, 999],
      pendientesAntes: 1,
      pendientesDespues: 1,
    });
  });
});

describe("medio antiguo reencolado", () => {
  it("un medio fuera de retención reencolado vuelve a pedir reenvío (D1) y se cierra con causa", async () => {
    const h = makeHarness({ config: { responseTimeoutMs: 200 } });
    // Tras la cola (JSON) el timestamp de WhatsApp llega como texto numérico (ver 9710b0a).
    const antiguo = waMessage({
      id: "REENCOLADO",
      seconds: 1_750_000_000 - 90 * 86_400,
      message: { imageMessage: { mimetype: "image/jpeg", fileLength: 18 } },
    });
    (antiguo as unknown as { messageTimestamp: unknown }).messageTimestamp = String(antiguo.messageTimestamp);
    h.net.downloadMedia.mockRejectedValue(Object.assign(new Error("410 Gone"), { output: { statusCode: 410 } }));

    h.service.captureSync(syncBatch({ messages: [antiguo] }));
    await h.service.drain();
    expect(h.store.queueCounts().done).toBe(1);

    // Se reencola como lo hace el script (método de la cola) y el carril lo vuelve a procesar.
    expect(h.store.requeueMediaDoneFrom(0, AHORA)).toBe(1);
    await h.service.drain();

    // Una petición de reenvío por pasada (la primera y la reencolada).
    expect(h.net.requestPlaceholderResend).toHaveBeenCalledTimes(2);
    expect(h.net.downloadMedia).not.toHaveBeenCalled();
    expect(h.core.posted[h.core.posted.length - 1]?.content).toMatchObject({
      type: "media",
      media: { objectKey: null, unavailableReason: "telefono_no_responde" },
    });
  });
});
