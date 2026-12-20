import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type CausaMedio, type DetalleMedio, type FaseMedio, faseInicial } from "../src/history/medios";
import { HistoryStore } from "../src/history/store";

// Bases de prueba fuera del repo y de /tmp (regla del proyecto): ~/.cache/mcg-work/informe-cola-test/<prueba>/.
const RAIZ = path.join(os.homedir(), ".cache", "mcg-work", "informe-cola-test");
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

function nuevaCola(): HistoryStore {
  contador += 1;
  return new HistoryStore(path.join(carpeta, `cola-${contador}.sqlite`));
}

/** Medio con causa final (no_disponible) y detalle, como lo deja la máquina de estados (medios.ts). */
function medioFinal(store: HistoryStore, clave: string, causa: CausaMedio, detalle: DetalleMedio | null): void {
  store.enqueue("media", clave, { event: { providerMessageId: clave } }, AHORA);
  const item = store.itemByKey(clave)!;
  const fase: FaseMedio = { ...faseInicial(AHORA), estado: "no_disponible", causa, detalle, reenvioIntentado: true };
  store.completarMedio(item.id, fase);
}

describe("contadoresInforme: errores graves desde la cola (D59 a)", () => {
  it("(d) un elemento dead cuenta como error grave, por tipo", () => {
    const store = nuevaCola();
    store.enqueue("message", "m1", { event: {} }, AHORA);
    store.dead(store.itemByKey("m1")!.id, "rechazado por el núcleo");
    store.enqueue("media", "med1", { event: {} }, AHORA);
    store.dead(store.itemByKey("med1")!.id, "rechazado por el núcleo");

    expect(store.contadoresInforme()).toMatchObject({
      colaDead: 2,
      colaDeadPorTipo: { message: 1, media: 1, backfill_chat: 0 },
    });
  });

  it("un elemento pendiente o hecho no es un error grave", () => {
    const store = nuevaCola();
    store.enqueue("message", "pendiente", { event: {} }, AHORA);
    medioFinal(store, "hecho", "telefono_no_responde", null);

    expect(store.contadoresInforme()).toMatchObject({ colaDead: 0, colaDeadPorTipo: { message: 0, media: 0, backfill_chat: 0 } });
  });
});

describe("contadoresInforme: fallos del teléfono frente a infraestructura (D59 b, D60)", () => {
  it("(c) infra_agotada no entra en los fallos de teléfono", () => {
    const store = nuevaCola();
    medioFinal(store, "infra", "error_descarga_persistente", "infra_agotada");

    expect(store.contadoresInforme()).toMatchObject({ fallosTelefono: 0, fallosInfraestructura: 1 });
  });

  it("(c) un fallo real del teléfono cuenta como fallo de teléfono y no como infraestructura", () => {
    const store = nuevaCola();
    medioFinal(store, "tel", "telefono_no_responde", null);
    medioFinal(store, "sin-medio", "telefono_sin_medio", null);

    expect(store.contadoresInforme()).toMatchObject({ fallosTelefono: 2, fallosInfraestructura: 0 });
  });

  it("un medio demasiado grande cuenta como fallo de teléfono, porque su detalle no es infraestructura", () => {
    const store = nuevaCola();
    medioFinal(store, "grande", "error_descarga_persistente", "demasiado_grande");

    expect(store.contadoresInforme()).toMatchObject({ fallosTelefono: 1, fallosInfraestructura: 0 });
  });

  it("un medio en curso o disponible no cuenta como fallo", () => {
    const store = nuevaCola();
    store.enqueue("media", "en-curso", { event: {} }, AHORA);
    store.guardarFase(store.itemByKey("en-curso")!.id, {
      ...faseInicial(AHORA),
      estado: "en_espera_infra",
      detalle: "infra_agotada",
      reenvioIntentado: true,
    });
    store.enqueue("media", "ok", { event: {} }, AHORA);
    store.completarMedio(store.itemByKey("ok")!.id, { ...faseInicial(AHORA), estado: "disponible" });

    expect(store.contadoresInforme()).toMatchObject({ fallosTelefono: 0, fallosInfraestructura: 0 });
  });

  it("los contadores se leen de la cola en cada llamada, sin guardar nada (COUNT al leer, D60)", () => {
    const store = nuevaCola();
    expect(store.contadoresInforme().colaDead).toBe(0);

    store.enqueue("media", "x", { event: {} }, AHORA);
    store.dead(store.itemByKey("x")!.id, "rechazado");
    expect(store.contadoresInforme().colaDead).toBe(1);
  });
});
