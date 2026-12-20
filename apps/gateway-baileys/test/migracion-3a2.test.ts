import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type ChatAntiguo, decidirMigracionChat, type DecisionMigracion, HistoryStore } from "../src/history/store";

/**
 * Unidad 3a2 (D91, D92): migración de bases creadas con esquemas anteriores al actual.
 * Los esquemas de partida se generan desde los commits 3468293 (previo a 3a) y 78aa3f8 (3a) y viven en test/fixtures:
 * no se escriben a mano. Reglas (decidirMigracionChat): complete exige ancla válida y una respuesta de recorrido (I-C1, D3,
 * DP6, D50). Sin ancla válida, partial con sin_ancla_valida. Un partial sin motivo, o un complete sin respuesta, vuelve a
 * recorrerse (pending con su backfill en la cola).
 */

const FIXTURES = fileURLToPath(new URL("./fixtures/", import.meta.url));
const RAIZ = path.join(os.homedir(), ".cache", "mcg-work", "f3u3a2-test");
const T = 1_750_000_000;

/** Clave JSON de un mensaje (la que guarda el cursor del chat). fromMe true es un mensaje propio: no es ancla (D50). */
const clave = (jid: string, id: string, fromMe: boolean): string => JSON.stringify({ remoteJid: jid, fromMe, id });

const OK = "ok@s.whatsapp.net";
const SIN_ANCLA = "sinancla@s.whatsapp.net";
const PROPIA = "propia@s.whatsapp.net";
const SIN_RECORRIDO = "sinrecorrido@s.whatsapp.net";
const VACIO = "vacio@s.whatsapp.net";
const PARCIAL = "parcial@s.whatsapp.net";
const PARCIAL_SIN_ANCLA = "parcialsinancla@s.whatsapp.net";
const PENDIENTE = "pendiente@s.whatsapp.net";
const IMPORTANDO = "importando@s.whatsapp.net";

/** Estado esperado de cada chat tras migrar el esquema previo a 3a (I-C1, DP6, D50 y transiciones de §2.1). */
const ESPERADO_PRE3A: Record<string, { state: string; motivo: string | null }> = {
  [OK]: { state: "complete", motivo: "completo_segun_whatsapp" },
  [SIN_ANCLA]: { state: "partial", motivo: "sin_ancla_valida" },
  [PROPIA]: { state: "partial", motivo: "sin_ancla_valida" },
  [SIN_RECORRIDO]: { state: "pending", motivo: null },
  [VACIO]: { state: "pending", motivo: null },
  [PARCIAL]: { state: "pending", motivo: null },
  [PARCIAL_SIN_ANCLA]: { state: "partial", motivo: "sin_ancla_valida" },
  [PENDIENTE]: { state: "pending", motivo: null },
  [IMPORTANDO]: { state: "importing", motivo: null },
};

const LIMITE = "limite@s.whatsapp.net";
const CON_ANCLA_SIN_MOTIVO = "conanclasinmotivo@s.whatsapp.net";
const PDR_SIN_ANCLA = "pdrsinancla@s.whatsapp.net";
const PDR = "pdr@s.whatsapp.net";
const COMPLETO_SIN_MOTIVO = "completosinmotivo@s.whatsapp.net";

type Fila = Record<string, unknown>;

/** Crea una base con el esquema previo a 3a y datos de cada caso. Devuelve el id de la última fila, ya borrada. */
function sembrarPrevio3a(file: string): { borrado: number } {
  const db = new DatabaseSync(file);
  try {
    db.exec(fs.readFileSync(path.join(FIXTURES, "esquema-previo-3a.sql"), "utf8"));
    const chat = db.prepare(
      "INSERT INTO history_chats (jid, kind, oldest_key, oldest_ts, newest_ts, state, messages_imported) VALUES (?, 'individual', ?, ?, ?, ?, ?)",
    );
    chat.run(OK, clave(OK, "A1", false), T, T + 100, "complete", 3);
    chat.run(SIN_ANCLA, null, null, T + 100, "complete", 2);
    chat.run(PROPIA, clave(PROPIA, "P1", true), T + 50, T + 60, "complete", 1);
    chat.run(SIN_RECORRIDO, clave(SIN_RECORRIDO, "R0", false), T, T + 100, "complete", 2);
    chat.run(VACIO, clave(VACIO, "V0", false), T, T + 100, "complete", 0);
    chat.run(PARCIAL, clave(PARCIAL, "Q0", false), T, T + 100, "partial", 1);
    chat.run(PARCIAL_SIN_ANCLA, null, null, T + 100, "partial", 0);
    chat.run(PENDIENTE, clave(PENDIENTE, "D0", false), T, T + 100, "pending", 0);
    chat.run(IMPORTANDO, clave(IMPORTANDO, "I0", false), T, T + 100, "importing", 1);

    const fila = db.prepare("INSERT INTO history_queue (kind, natural_key, payload, status, next_attempt_at, created_at) VALUES (?, ?, '{}', ?, 0, 0)");
    const filas: Array<[string, string]> = [
      [`${OK}|A1|msg`, "done"],
      [`${OK}|A2|msg`, "done"],
      [`${OK}|A3|msg`, "done"],
      [`backfill|${OK}`, "done"],
      [`${SIN_ANCLA}|S1|msg`, "done"],
      [`${SIN_ANCLA}|S2|msg`, "done"],
      [`${PROPIA}|P1|msg`, "done"],
      [`${SIN_RECORRIDO}|R1|msg`, "done"],
      [`${SIN_RECORRIDO}|R2|msg`, "done"],
      [`${PARCIAL}|Q1|msg`, "pending"],
      [`${PENDIENTE}|D1|msg`, "pending"],
      [`${IMPORTANDO}|I1|msg`, "done"],
      [`backfill|${IMPORTANDO}`, "pending"],
      [`${PARCIAL_SIN_ANCLA}|X1|msg`, "done"],
    ];
    for (const [natural, status] of filas) {
      fila.run(natural.startsWith("backfill|") ? "backfill_chat" : "message", natural, status);
    }
    // La última fila se borra: la secuencia AUTOINCREMENT debe recordar su id (un id borrado no se reutiliza).
    const ultima = db.prepare("SELECT id FROM history_queue WHERE natural_key = ?").get(`${PARCIAL_SIN_ANCLA}|X1|msg`) as { id: number };
    db.prepare("DELETE FROM history_queue WHERE id = ?").run(ultima.id);
    return { borrado: ultima.id };
  } finally {
    db.close();
  }
}

/** Crea una base con el esquema de la unidad 3a (con motivo, sin CHECK) y datos con motivos y estados de cada caso. */
function sembrarTresA(file: string): void {
  const db = new DatabaseSync(file);
  try {
    db.exec(fs.readFileSync(path.join(FIXTURES, "esquema-3a.sql"), "utf8"));
    const chat = db.prepare(
      "INSERT INTO history_chats (jid, kind, oldest_key, oldest_ts, newest_ts, state, motivo, messages_imported) VALUES (?, 'individual', ?, ?, ?, ?, ?, ?)",
    );
    chat.run(LIMITE, clave(LIMITE, "L0", false), T, T + 100, "partial", "limite_mensajes", 5);
    chat.run(CON_ANCLA_SIN_MOTIVO, clave(CON_ANCLA_SIN_MOTIVO, "S0", false), T, T + 100, "partial", "sin_ancla_valida", 1);
    chat.run(PDR_SIN_ANCLA, null, null, T + 100, "pendiente_de_red", "sin_bloque_on_demand", 0);
    chat.run(PDR, clave(PDR, "B0", false), T, T + 100, "pendiente_de_red", "sin_bloque_on_demand", 2);
    chat.run(COMPLETO_SIN_MOTIVO, clave(COMPLETO_SIN_MOTIVO, "C0", false), T, T + 100, "complete", null, 4);
    db.prepare("INSERT INTO history_queue (kind, natural_key, payload, status, next_attempt_at, created_at) VALUES ('backfill_chat', ?, '{}', 'done', 0, 0)").run(
      `backfill|${COMPLETO_SIN_MOTIVO}`,
    );
  } finally {
    db.close();
  }
}

/** Fotografía de lo que la migración no debe perder: chats, cola, secuencia y esquema de tablas. */
function foto(file: string): { chats: Fila[]; cola: Fila[]; secuencia: Fila | undefined; tablas: Fila[] } {
  const db = new DatabaseSync(file);
  try {
    return {
      chats: db.prepare("SELECT jid, kind, oldest_key, oldest_ts, newest_ts, state, messages_imported FROM history_chats ORDER BY jid").all() as Fila[],
      cola: db.prepare("SELECT id, kind, natural_key, payload, status FROM history_queue ORDER BY id").all() as Fila[],
      secuencia: db.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'history_queue'").get() as Fila | undefined,
      tablas: db.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as Fila[],
    };
  } finally {
    db.close();
  }
}

/** Un chat sin su estado: lo que la migración puede cambiar es solo el estado y el motivo. */
function sinEstado(fila: Fila): Fila {
  const { state: _estado, ...resto } = fila;
  return resto;
}

describe("migración desde el esquema previo a 3a (commit 3468293)", () => {
  let carpeta = "";

  beforeAll(() => {
    fs.mkdirSync(RAIZ, { recursive: true });
    carpeta = fs.mkdtempSync(path.join(RAIZ, "run-"));
  });

  afterAll(() => {
    // Solo borra el directorio que creó esta prueba.
    if (carpeta) fs.rmSync(carpeta, { recursive: true, force: true });
  });

  it("migra sin perder filas, corrige los estados (I-C1, DP6, D50) y no reutiliza ids", () => {
    const file = path.join(carpeta, "uno.sqlite");
    const { borrado } = sembrarPrevio3a(file);
    const antes = foto(file);

    const store = new HistoryStore(file);
    try {
      for (const [jid, esperado] of Object.entries(ESPERADO_PRE3A)) {
        expect(store.getChat(jid), jid).toMatchObject(esperado);
      }
    } finally {
      store.close();
    }

    const despues = foto(file);
    // Ningún chat se pierde, y solo cambian estado y motivo.
    expect(despues.chats.map(sinEstado)).toEqual(antes.chats.map(sinEstado));
    // Ninguna fila de cola previa se pierde ni cambia (id, clave, estado y payload).
    const despuesPorId = new Map(despues.cola.map((f) => [Number(f.id), f]));
    for (const previa of antes.cola) {
      expect(despuesPorId.get(Number(previa.id)), JSON.stringify(previa)).toEqual(previa);
    }
    // Se añade solo el recorrido que falta: un backfill por cada chat que vuelve a recorrerse.
    expect(despues.cola.length).toBe(antes.cola.length + 3);
    const nuevas = despues.cola.filter((f) => Number(f.id) > borrado);
    expect(nuevas.map((f) => String(f.natural_key)).sort()).toEqual([`backfill|${PARCIAL}`, `backfill|${SIN_RECORRIDO}`, `backfill|${VACIO}`].sort());
    expect(nuevas.every((f) => f.status === "pending")).toBe(true);
    // La secuencia sigue a la base anterior: los ids nuevos empiezan después del borrado.
    expect(nuevas.map((f) => Number(f.id)).sort((a, b) => a - b)).toEqual([borrado + 1, borrado + 2, borrado + 3]);
  });

  it("un segundo arranque no cambia nada (idempotente)", () => {
    const file = path.join(carpeta, "dos.sqlite");
    sembrarPrevio3a(file);
    new HistoryStore(file).close();
    const primera = foto(file);

    new HistoryStore(file).close();
    expect(foto(file)).toEqual(primera);
  });

  it.each(["cola", "chats"] as const)(
    "si la migración falla en el paso %s, se revierte entera y el arranque da un error claro (sin estado a medias)",
    (paso) => {
      const file = path.join(carpeta, `fallo-${paso}.sqlite`);
      sembrarPrevio3a(file);
      const antes = foto(file);

      expect(
        () =>
          new HistoryStore(file, {
            alPasoMigracion: (actual) => {
              if (actual === paso) throw new Error("fallo inyectado");
            },
          }),
      ).toThrow(new RegExp(`paso "${paso}"[\\s\\S]*revirtió[\\s\\S]*fallo inyectado`));

      // Tras el fallo, la base queda exactamente como estaba: mismos chats, misma cola, mismo esquema y misma secuencia.
      expect(foto(file)).toEqual(antes);

      // Sin el fallo, la misma base migra completa.
      const store = new HistoryStore(file);
      try {
        expect(store.getChat(OK)).toMatchObject({ state: "complete", motivo: "completo_segun_whatsapp" });
      } finally {
        store.close();
      }
    },
  );

  it("la base migrada exige motivo a partial y a pendiente_de_red, y no a pending, importing ni complete", () => {
    const file = path.join(carpeta, "check.sqlite");
    sembrarPrevio3a(file);
    const store = new HistoryStore(file);
    try {
      expect(() => store.setChatState(OK, "partial")).toThrow(/CHECK/);
      expect(() => store.setChatState(OK, "pendiente_de_red")).toThrow(/CHECK/);
      expect(() => store.setChatState(OK, "partial", "limite_mensajes")).not.toThrow();
      expect(() => store.setChatState(OK, "importing")).not.toThrow();
      expect(() => store.setChatState(OK, "complete")).not.toThrow();
    } finally {
      store.close();
    }
  });
});

describe("migración desde el esquema de la unidad 3a (commit 78aa3f8)", () => {
  let carpeta = "";

  beforeAll(() => {
    fs.mkdirSync(RAIZ, { recursive: true });
    carpeta = fs.mkdtempSync(path.join(RAIZ, "tres-a-"));
  });

  afterAll(() => {
    if (carpeta) fs.rmSync(carpeta, { recursive: true, force: true });
  });

  it("conserva los motivos válidos, reevalúa los que no lo son y completa el motivo de complete", () => {
    const file = path.join(carpeta, "tres-a.sqlite");
    sembrarTresA(file);
    const antes = foto(file);

    const store = new HistoryStore(file);
    try {
      expect(store.getChat(LIMITE)).toMatchObject({ state: "partial", motivo: "limite_mensajes" });
      expect(store.getChat(CON_ANCLA_SIN_MOTIVO)).toMatchObject({ state: "pending", motivo: null });
      expect(store.getChat(PDR_SIN_ANCLA)).toMatchObject({ state: "partial", motivo: "sin_ancla_valida" });
      expect(store.getChat(PDR)).toMatchObject({ state: "pendiente_de_red", motivo: "sin_bloque_on_demand" });
      expect(store.getChat(COMPLETO_SIN_MOTIVO)).toMatchObject({ state: "complete", motivo: "completo_segun_whatsapp" });
    } finally {
      store.close();
    }

    const despues = foto(file);
    expect(despues.chats.map(sinEstado)).toEqual(antes.chats.map(sinEstado));
    // Las filas de cola previas no cambian; solo se añade el backfill que el chat con ancla y sin motivo necesita.
    expect(despues.cola.filter((f) => antes.cola.some((a) => a.id === f.id))).toEqual(antes.cola);
    expect(despues.cola.length).toBe(antes.cola.length + 1);
    expect(despues.cola.some((f) => f.natural_key === `backfill|${CON_ANCLA_SIN_MOTIVO}` && f.status === "pending")).toBe(true);
  });
});

describe("decidirMigracionChat (reglas de la migración, unidad 3a2)", () => {
  const ANCLA_VALIDA = { oldestKey: clave(OK, "A1", false), oldestTs: T };
  const SIN_ANCLA_ = { oldestKey: null, oldestTs: null };
  const ANCLA_PROPIA = { oldestKey: clave(OK, "P1", true), oldestTs: T };
  const base = { motivo: null, recorrido: false, incidenciaHora: false };
  const pendiente: DecisionMigracion = { state: "pending", motivo: null, recorrer: false };
  const sinAnclaValida: DecisionMigracion = { state: "partial", motivo: "sin_ancla_valida", recorrer: false };
  const recorrer: DecisionMigracion = { state: "pending", motivo: null, recorrer: true };

  const casos: Array<[string, ChatAntiguo, DecisionMigracion]> = [
    ["pending se conserva sin ancla", { ...base, state: "pending", ...SIN_ANCLA_ }, pendiente],
    ["importing se conserva", { ...base, state: "importing", ...ANCLA_VALIDA }, { state: "importing", motivo: null, recorrer: false }],
    ["complete sin ancla pasa a partial sin_ancla_valida (DP6)", { ...base, state: "complete", recorrido: true, ...SIN_ANCLA_ }, sinAnclaValida],
    ["complete con solo ancla propia no tiene ancla (D50)", { ...base, state: "complete", recorrido: true, ...ANCLA_PROPIA }, sinAnclaValida],
    ["complete sin respuesta de recorrido vuelve a recorrerse (I-C1)", { ...base, state: "complete", ...ANCLA_VALIDA }, recorrer],
    [
      "complete con ancla y respuesta queda complete",
      { ...base, state: "complete", recorrido: true, ...ANCLA_VALIDA },
      { state: "complete", motivo: "completo_segun_whatsapp", recorrer: false },
    ],
    [
      "complete con cuarentena de hora no queda complete (D71)",
      { ...base, state: "complete", recorrido: true, incidenciaHora: true, ...ANCLA_VALIDA },
      { state: "partial", motivo: "hora_invalida", recorrer: false },
    ],
    ["partial sin motivo con ancla vuelve a recorrerse", { ...base, state: "partial", ...ANCLA_VALIDA }, recorrer],
    ["partial con sin_ancla_valida y ancla vuelve a recorrerse", { ...base, state: "partial", motivo: "sin_ancla_valida", ...ANCLA_VALIDA }, recorrer],
    [
      "partial con limite_mensajes y ancla conserva su motivo",
      { ...base, state: "partial", motivo: "limite_mensajes", ...ANCLA_VALIDA },
      { state: "partial", motivo: "limite_mensajes", recorrer: false },
    ],
    ["partial sin ancla pasa a sin_ancla_valida aunque tenga otro motivo", { ...base, state: "partial", motivo: "limite_mensajes", ...SIN_ANCLA_ }, sinAnclaValida],
    [
      "pendiente_de_red sin motivo recibe sin_bloque_on_demand",
      { ...base, state: "pendiente_de_red", ...ANCLA_VALIDA },
      { state: "pendiente_de_red", motivo: "sin_bloque_on_demand", recorrer: false },
    ],
    ["pendiente_de_red sin ancla pasa a sin_ancla_valida", { ...base, state: "pendiente_de_red", motivo: "sin_bloque_on_demand", ...SIN_ANCLA_ }, sinAnclaValida],
  ];

  it.each(casos)("%s", (_nombre, entrada, esperado) => {
    expect(decidirMigracionChat(entrada)).toEqual(esperado);
  });
});
