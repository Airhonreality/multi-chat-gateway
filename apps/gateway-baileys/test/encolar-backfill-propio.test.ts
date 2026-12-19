import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { HistoryStore } from "../src/history/store";
import { encolarBackfillPropio, leerArgumentosPropio } from "../scripts/encolar-backfill-propio";

// Bases de prueba fuera del repo y de /tmp (regla del proyecto): ~/.cache/mcg-work/encolar-backfill-propio-test/<run>/.
const RAIZ = path.join(os.homedir(), ".cache", "mcg-work", "encolar-backfill-propio-test");
const AHORA = 1_750_000_000_000;
const SEG = 1_750_000_000;

let carpeta = "";
let contador = 0;

beforeAll(() => {
  fs.mkdirSync(RAIZ, { recursive: true });
  carpeta = fs.mkdtempSync(path.join(RAIZ, "run-"));
});

afterAll(() => {
  fs.rmSync(carpeta, { recursive: true, force: true });
});

/** Elemento de historial (mensaje o medio) con la forma del payload que escribe el servicio. */
function elemento(store: HistoryStore, jid: string, kind: "message" | "media", id: string, direction: "inbound" | "outbound", segundos: number) {
  const occurredAt = new Date(segundos * 1000).toISOString();
  store.enqueue(kind, `${jid}|${id}|${kind === "message" ? "msg" : "med"}`, { event: { direction, providerMessageId: id, occurredAt } }, AHORA);
}

/**
 * Chats de prueba (JIDs ficticios):
 *  P: complete sin cursor, solo mensajes propios; el más antiguo "3EB0-PB" (t=1000) -> elegible, prefijo 3EB0
 *  Q: complete sin cursor, medio propio (t=500) y mensaje propio (t=900)           -> elegible, ancla el medio
 *  R: complete sin cursor, con un mensaje entrante                                 -> no elegible (ancla entrante)
 *  S: complete sin cursor y sin elementos (grupo C)                                 -> no elegible
 *  T: complete con cursor entrante y elementos propios                              -> no elegible
 *  U: pending sin cursor, solo propios                                              -> no elegible
 */
function baseDePrueba(): { file: string; store: HistoryStore } {
  const file = path.join(carpeta, `historial-${(contador += 1)}.sqlite`);
  const store = new HistoryStore(file);
  for (const jid of ["p@s.whatsapp.net", "q@s.whatsapp.net", "r@s.whatsapp.net", "s@s.whatsapp.net", "t@s.whatsapp.net", "u@s.whatsapp.net"]) {
    store.ensureChat(jid, "individual", null);
  }
  for (const jid of ["p@s.whatsapp.net", "q@s.whatsapp.net", "r@s.whatsapp.net", "s@s.whatsapp.net", "t@s.whatsapp.net"]) {
    store.setChatState(jid, "complete");
  }
  store.setChatState("u@s.whatsapp.net", "pending");
  elemento(store, "p@s.whatsapp.net", "message", "3EB0-PB", "outbound", 1000);
  elemento(store, "p@s.whatsapp.net", "message", "3EB0-PC", "outbound", 2000);
  elemento(store, "q@s.whatsapp.net", "media", "QM-500", "outbound", 500);
  elemento(store, "q@s.whatsapp.net", "message", "QN-900", "outbound", 900);
  elemento(store, "r@s.whatsapp.net", "message", "RO-100", "outbound", 100);
  elemento(store, "r@s.whatsapp.net", "message", "RI-200", "inbound", 200);
  store.advanceCursor("t@s.whatsapp.net", '{"id":"TI"}', SEG - 60);
  elemento(store, "t@s.whatsapp.net", "message", "TO-700", "outbound", 700);
  elemento(store, "u@s.whatsapp.net", "message", "UO-300", "outbound", 300);
  return { file, store };
}

describe("encolar backfill de chats con ancla propia (grupo B)", () => {
  it("dry-run cuenta los elegibles con su prefijo de ancla y no escribe nada", () => {
    const { file, store } = baseDePrueba();
    store.close();

    const resultado = encolarBackfillPropio({ file, dryRun: true });

    expect(resultado).toEqual({ dryRun: true, elegibles: 2, lote: 2, reabiertos: 0, ultimoId: "q@s.whatsapp.net", porPrefijo: { "3EB0": 1, otro: 1 } });
    const lectura = new HistoryStore(file, { readOnly: true });
    expect(lectura.getChat("p@s.whatsapp.net")).toMatchObject({ state: "complete", oldestKey: null });
    expect(lectura.itemByKey("backfill|p@s.whatsapp.net")).toBeNull();
    lectura.close();
  });

  it("aplica: el ancla es el elemento propio más antiguo (en segundos) y el chat se reabre con su backfill", () => {
    const { file, store } = baseDePrueba();
    store.close();

    const resultado = encolarBackfillPropio({ file, dryRun: false, now: AHORA });

    expect(resultado).toEqual({ dryRun: false, elegibles: 2, lote: 2, reabiertos: 2, ultimoId: "q@s.whatsapp.net", porPrefijo: { "3EB0": 1, otro: 1 } });
    const lectura = new HistoryStore(file, { readOnly: true });
    const p = lectura.getChat("p@s.whatsapp.net");
    expect(p).toMatchObject({ state: "pending", oldestTs: 1000 });
    expect(JSON.parse(p!.oldestKey!)).toMatchObject({ remoteJid: "p@s.whatsapp.net", fromMe: true, id: "3EB0-PB" });
    expect(lectura.itemByKey("backfill|p@s.whatsapp.net")).toMatchObject({ kind: "backfill_chat", status: "pending" });
    const q = lectura.getChat("q@s.whatsapp.net");
    expect(JSON.parse(q!.oldestKey!)).toMatchObject({ fromMe: true, id: "QM-500" });
    expect(q).toMatchObject({ state: "pending", oldestTs: 500 });
    // Los no elegibles no se tocan.
    expect(lectura.getChat("r@s.whatsapp.net")).toMatchObject({ state: "complete", oldestKey: null });
    expect(lectura.getChat("s@s.whatsapp.net")).toMatchObject({ state: "complete", oldestKey: null });
    expect(lectura.getChat("t@s.whatsapp.net")).toMatchObject({ state: "complete", oldestTs: SEG - 60 });
    expect(lectura.getChat("u@s.whatsapp.net")).toMatchObject({ state: "pending", oldestKey: null });
    expect(lectura.itemByKey("backfill|r@s.whatsapp.net")).toBeNull();
    lectura.close();
  });

  it("repetir la escritura no reabre de nuevo: después de aplicar, el dry-run cuenta 0", () => {
    const { file, store } = baseDePrueba();
    store.close();
    encolarBackfillPropio({ file, dryRun: false, now: AHORA });

    expect(encolarBackfillPropio({ file, dryRun: false, now: AHORA })).toMatchObject({ elegibles: 0, reabiertos: 0 });
    expect(encolarBackfillPropio({ file, dryRun: true })).toMatchObject({ elegibles: 0 });
  });

  it("falla si la base no existe, sin crearla", () => {
    const file = path.join(carpeta, "no-existe.sqlite");
    expect(() => encolarBackfillPropio({ file, dryRun: true })).toThrow(/no existe la base/);
    expect(fs.existsSync(file)).toBe(false);
  });
});

/** Grupo B de n chats (JIDs ficticios c001..cNNN), cada uno con un solo mensaje propio y sin cursor. */
function jidDe(i: number): string {
  return `c${String(i).padStart(3, "0")}@s.whatsapp.net`;
}

function baseGrupoB(n: number): { file: string } {
  const file = path.join(carpeta, `historial-${(contador += 1)}.sqlite`);
  const store = new HistoryStore(file);
  for (let i = 1; i <= n; i += 1) {
    store.ensureChat(jidDe(i), "individual", null);
    store.setChatState(jidDe(i), "complete");
    elemento(store, jidDe(i), "message", `G${i}`, "outbound", SEG - 10_000 + i);
  }
  store.close();
  return { file };
}

/** Números (1-based) de los chats del grupo B que están en pending, es decir, reabiertos. */
function reabiertosEn(file: string, n: number): string[] {
  const lectura = new HistoryStore(file, { readOnly: true });
  try {
    const reabiertos: string[] = [];
    for (let i = 1; i <= n; i += 1) {
      if (lectura.getChat(jidDe(i))?.state === "pending") reabiertos.push(jidDe(i));
    }
    return reabiertos;
  } finally {
    lectura.close();
  }
}

describe("encolar backfill del grupo B por lotes (--limite y --desde)", () => {
  it("con 282 elegibles y --limite 50, el dry-run muestra el lote y su último id, y no escribe", () => {
    const { file } = baseGrupoB(282);

    const resultado = encolarBackfillPropio({ file, dryRun: true, limite: 50 });

    expect(resultado).toMatchObject({ elegibles: 282, lote: 50, reabiertos: 0, ultimoId: jidDe(50) });
    expect(reabiertosEn(file, 282)).toEqual([]);
  });

  it("--limite 50 reabre exactamente los 50 primeros en orden ascendente por id de chat", () => {
    const { file } = baseGrupoB(282);

    expect(encolarBackfillPropio({ file, dryRun: false, now: AHORA, limite: 50 })).toMatchObject({ elegibles: 282, lote: 50, reabiertos: 50 });
    expect(reabiertosEn(file, 282)).toEqual(Array.from({ length: 50 }, (_, k) => jidDe(k + 1)));
  });

  it("--desde con el último id del lote reabre los siguientes 50, sin repetir ninguno", () => {
    const { file } = baseGrupoB(282);
    encolarBackfillPropio({ file, dryRun: false, now: AHORA, limite: 50 });
    const ultimo = jidDe(50);

    expect(encolarBackfillPropio({ file, dryRun: true, limite: 50, desde: ultimo })).toMatchObject({ lote: 50, reabiertos: 0, ultimoId: jidDe(100) });
    expect(encolarBackfillPropio({ file, dryRun: false, now: AHORA, limite: 50, desde: ultimo })).toMatchObject({ lote: 50, reabiertos: 50 });
    expect(reabiertosEn(file, 282)).toEqual(Array.from({ length: 100 }, (_, k) => jidDe(k + 1)));
  });

  it("recorriendo lotes de 50 hasta agotar el grupo, cada chat se reabre una sola vez", () => {
    const { file } = baseGrupoB(282);
    const tamanos: number[] = [];
    let reabiertos = 0;
    let desde: string | undefined;
    for (let vuelta = 0; vuelta < 20; vuelta += 1) {
      const resultado = encolarBackfillPropio({ file, dryRun: false, now: AHORA, limite: 50, desde });
      if (resultado.lote === 0) break;
      tamanos.push(resultado.lote);
      reabiertos += resultado.reabiertos;
      desde = resultado.ultimoId ?? undefined;
    }

    expect(tamanos).toEqual([50, 50, 50, 50, 50, 32]);
    expect(reabiertos).toBe(282);
    expect(reabiertosEn(file, 282)).toHaveLength(282);
  });

  it("sin --limite, el lote es todo lo elegible después de --desde", () => {
    const { file } = baseGrupoB(10);

    expect(encolarBackfillPropio({ file, dryRun: true, desde: jidDe(4) })).toMatchObject({ elegibles: 10, lote: 6, ultimoId: jidDe(10) });
  });

  it("rechaza --limite que no sea un entero positivo y --desde que no parezca un JID", () => {
    expect(() => leerArgumentosPropio(["--db", "x.sqlite", "--limite", "0"])).toThrow(/--limite/);
    expect(() => leerArgumentosPropio(["--db", "x.sqlite", "--limite", "abc"])).toThrow(/--limite/);
    expect(() => leerArgumentosPropio(["--db", "x.sqlite", "--desde", "sin-arroba"])).toThrow(/--desde/);
    expect(leerArgumentosPropio(["--db", "x.sqlite", "--limite", "50", "--desde", "c050@s.whatsapp.net", "--dry-run"])).toMatchObject({
      limite: 50,
      desde: "c050@s.whatsapp.net",
      dryRun: true,
    });
  });
});
