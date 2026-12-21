import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { HistoryStore } from "../src/history/store";

/** Carpeta de trabajo de las pruebas de D120 (nunca /tmp: es RAM). Cada prueba crea y borra su subcarpeta. */
const RAIZ_PRUEBAS = path.join(os.homedir(), ".cache", "mcg-work", "d120");

describe("HistoryStore: recálculo único de la completitud (D120)", () => {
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

  /** Base con el estado que dejó U4 (D119): chats con marca de armado sin tráfico y sin recálculo aplicado. */
  function basePreD120(): void {
    const store = new HistoryStore(file);
    store.ensureChat("con-backfill", "individual", null);
    store.setChatState("con-backfill", "complete", "completo_segun_whatsapp");
    store.setEstadoRecuperacion("con-backfill", "partial", "sin_ancla_superior");
    store.ensureChat("sin-backfill", "individual", null);
    store.setEstadoRecuperacion("sin-backfill", "partial", "sin_ancla_superior");
    store.ensureChat("con-hueco", "individual", null);
    store.setChatState("con-hueco", "complete", "completo_segun_whatsapp");
    store.setEstadoRecuperacion("con-hueco", "partial", "ancla_inferior_no_encontrada");
    store.close();
    const raw = new DatabaseSync(file);
    raw.exec("DELETE FROM history_meta WHERE key = 'recalculo_completitud'");
    raw.close();
  }

  it("(e) el recálculo es idempotente: al abrir ya lo aplicó, y las pasadas siguientes no cambian nada", () => {
    basePreD120();
    const store = new HistoryStore(file);
    const estado = store.allChats().map((c) => [c.jid, c.state, c.motivo]);
    const primera = store.recalcularCompletitud();
    const segunda = store.recalcularCompletitud();

    expect(primera).toBe(0);
    expect(segunda).toBe(0);
    expect(store.allChats().map((c) => [c.jid, c.state, c.motivo])).toEqual(estado);
    store.close();
  });

  it("aplica el recálculo al abrir una base sin la marca, y una sola vez", () => {
    basePreD120();
    const store = new HistoryStore(file);
    expect(store.getChat("con-backfill")).toMatchObject({ state: "complete", motivo: "completo_segun_whatsapp", completoBackfill: true });
    expect(store.getChat("sin-backfill")).toMatchObject({ state: "partial", motivo: "sin_ancla_valida", completoBackfill: false });
    expect(store.getChat("con-hueco")).toMatchObject({ state: "partial", motivo: "ancla_inferior_no_encontrada", completoBackfill: true });
    expect(store.getMeta("recalculo_completitud")).toBe("d120");
    store.close();

    // Reabrir no vuelve a recalcular: la marca ya está puesta. Un cambio posterior del motivo se conserva.
    const otra = new HistoryStore(file);
    otra.setEstadoRecuperacion("con-backfill", "partial", "sin_ancla_superior");
    otra.close();
    const reabierta = new HistoryStore(file);
    expect(reabierta.getChat("con-backfill")).toMatchObject({ state: "partial", motivo: "sin_ancla_superior" });
    reabierta.close();
  });
});
