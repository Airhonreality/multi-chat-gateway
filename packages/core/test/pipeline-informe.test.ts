import { describe, expect, it } from "vitest";
import {
  construirInforme,
  contarIntervenciones,
  crearEntradaDiario,
  parseDiario,
  producirInforme,
  serializarEntradaDiario,
  type ContadoresBase,
  type ContadoresCola,
  type DiarioLeido,
  type EntradaDiario,
  type LectorInforme,
  type VentanaPasada,
} from "../src";

const VENTANA: VentanaPasada = { inicio: "2026-12-20T10:00:00.000Z", fin: "2026-12-20T12:00:00.000Z" };
const GENERADO = new Date("2026-12-20T12:05:00.000Z");
const BASE_LIMPIA: ContadoresBase = {
  paresDuplicados: 0,
  lidSinNumero: 0,
  sinNombreSinNumero: 0,
  statusBroadcast: { conversaciones: 0, mensajes: 0 },
};
const COLA_LIMPIA: ContadoresCola = {
  colaDead: 0,
  colaDeadPorTipo: { message: 0, media: 0, backfill_chat: 0 },
  fallosTelefono: 0,
  fallosInfraestructura: 0,
};
const DIARIO_VACIO: DiarioLeido = { entradas: [], lineasNoValidas: 0 };

function entrada(tipo: EntradaDiario["tipo"], momento: string, motivo = "prueba"): EntradaDiario {
  return { tipo, momento, motivo };
}

function informeCon(partes: {
  base?: Partial<ContadoresBase>;
  cola?: Partial<ContadoresCola>;
  diario?: DiarioLeido;
}) {
  return construirInforme({
    base: { ...BASE_LIMPIA, ...partes.base },
    cola: { ...COLA_LIMPIA, ...partes.cola },
    diario: partes.diario ?? DIARIO_VACIO,
    ventana: VENTANA,
    generado: GENERADO,
  });
}

/* C10: contador de intervenciones (diseño §6, D9: el informe lo produce el pipeline). */
describe("C10: contador de intervenciones manuales", () => {
  it("un ciclo automático sin entradas da 0 intervenciones y la pasada es válida", () => {
    expect(contarIntervenciones([], VENTANA)).toEqual({ total: 0, manuales: 0, reinicios: 0, scriptsAjenos: 0 });
    const informe = informeCon({});
    expect(informe.intervenciones).toMatchObject({ total: 0, manuales: 0, valida: true });
  });

  it("cada intervención del diario dentro de la ventana cuenta, ninguna fuera", () => {
    const diario = [
      entrada("manual", "2026-12-20T09:59:59.000Z"), // antes del inicio: fuera
      entrada("manual", "2026-12-20T10:00:00.000Z"), // en el inicio: dentro
      entrada("manual", "2026-12-20T11:00:00.000Z"), // dentro
      entrada("manual", "2026-12-20T12:00:00.000Z"), // en el fin: dentro
      entrada("manual", "2026-12-20T12:00:01.000Z"), // después del fin: fuera
    ];
    expect(contarIntervenciones(diario, VENTANA).manuales).toBe(3);
  });

  it("las acciones de la ventana de arranque (antes del inicio de la pasada) no cuentan", () => {
    const diario = [
      entrada("manual", "2026-12-20T09:00:00.000Z"),
      entrada("reinicio", "2026-12-20T09:30:00.000Z"),
    ];
    expect(contarIntervenciones(diario, VENTANA).total).toBe(0);
  });

  it("una intervención manual registrada sube el contador y deja la pasada como no válida", () => {
    const informe = informeCon({
      diario: { entradas: [entrada("manual", "2026-12-20T11:00:00.000Z", "retoque de la base")], lineasNoValidas: 0 },
    });
    expect(informe.intervenciones).toMatchObject({ total: 1, manuales: 1, valida: false });
  });

  it("un reinicio de proceso durante la ventana cuenta como intervención", () => {
    expect(contarIntervenciones([entrada("reinicio", "2026-12-20T11:00:00.000Z")], VENTANA)).toEqual({
      total: 1,
      manuales: 0,
      reinicios: 1,
      scriptsAjenos: 0,
    });
  });

  it("un script ajeno durante la ventana cuenta como intervención", () => {
    expect(contarIntervenciones([entrada("script_ajeno", "2026-12-20T11:00:00.000Z")], VENTANA)).toMatchObject({
      total: 1,
      scriptsAjenos: 1,
    });
  });

  it("una línea del diario que no se puede leer deja la pasada como no válida y se cuenta", () => {
    const leido = parseDiario(`${serializarEntradaDiario(entrada("manual", "2026-12-20T11:00:00.000Z"))}\n{no es json\n\n`);
    expect(leido.entradas).toHaveLength(1);
    expect(leido.lineasNoValidas).toBe(1);
    expect(informeCon({ diario: leido }).intervenciones).toMatchObject({ lineas_no_validas: 1, valida: false });
  });
});

describe("entradas del diario", () => {
  it("crearEntradaDiario fija el momento en ISO y recorta el motivo", () => {
    const e = crearEntradaDiario({ tipo: "manual", motivo: "  ajuste  ", momento: new Date("2026-12-20T11:00:00Z") });
    expect(e).toEqual({ tipo: "manual", momento: "2026-12-20T11:00:00.000Z", motivo: "ajuste" });
  });

  it("crearEntradaDiario rechaza un motivo vacío o demasiado largo", () => {
    expect(() => crearEntradaDiario({ tipo: "manual", motivo: "   ", momento: new Date() })).toThrow(/motivo/);
    expect(() => crearEntradaDiario({ tipo: "manual", motivo: "x".repeat(501), momento: new Date() })).toThrow(/motivo/);
  });

  it("serializarEntradaDiario produce una sola línea que parseDiario vuelve a leer igual", () => {
    const e = entrada("manual", "2026-12-20T11:00:00.000Z", "motivo con\ncambio de línea");
    const linea = serializarEntradaDiario(e);
    expect(linea).not.toContain("\n");
    expect(parseDiario(linea).entradas).toEqual([e]);
  });
});

/* C7 y D59: errores graves y fallos separados. */
describe("errores graves y fallos (C7, D59)", () => {
  it("un elemento dead de la cola cuenta como error grave, por tipo (D59 a)", () => {
    const informe = informeCon({
      cola: { colaDead: 2, colaDeadPorTipo: { message: 1, media: 1, backfill_chat: 0 } },
    });
    expect(informe.errores_graves).toEqual({
      total: 2,
      cola_dead: { total: 2, por_tipo: { message: 1, media: 1, backfill_chat: 0 } },
    });
  });

  it("los fallos de infraestructura van separados de los del teléfono y no se suman (D59 b)", () => {
    const informe = informeCon({ cola: { fallosTelefono: 3, fallosInfraestructura: 2 } });
    expect(informe.fallos).toEqual({ telefono: 3, infraestructura: 2 });
  });
});

/* C7 (D83) e I-N2: pares y nombres sin número. */
describe("C7 (pares) e I-N2 (sin nombre) en el informe", () => {
  it("los pares duplicados y los @lid sin número se copian del lector de la base", () => {
    expect(informeCon({ base: { paresDuplicados: 1, lidSinNumero: 2 } }).c7).toEqual({
      pares_duplicados: 1,
      lid_sin_numero: 2,
      status_broadcast: { conversaciones: 0, mensajes: 0 },
    });
  });

  it("(C7) los estados status@broadcast guardados como chat se cuentan en c7.status_broadcast (esperado 0)", () => {
    expect(informeCon({ base: { statusBroadcast: { conversaciones: 1, mensajes: 3 } } }).c7).toEqual({
      pares_duplicados: 0,
      lid_sin_numero: 0,
      status_broadcast: { conversaciones: 1, mensajes: 3 },
    });
  });

  it("los contactos sin nombre real y sin número se cuentan en nombres (I-N2)", () => {
    expect(informeCon({ base: { sinNombreSinNumero: 4 } }).nombres).toEqual({ sin_nombre_sin_numero: 4 });
  });
});

/* El pipeline produce el informe leyendo los tres orígenes en cada llamada (COUNT al leer, D60). */
describe("producirInforme: el pipeline lee los orígenes en cada llamada", () => {
  it("combina base, cola y diario en un único informe con versión y ventana", async () => {
    const lector: LectorInforme = {
      base: async () => ({ ...BASE_LIMPIA, paresDuplicados: 1 }),
      cola: async () => ({ ...COLA_LIMPIA, colaDead: 1, colaDeadPorTipo: { message: 0, media: 1, backfill_chat: 0 } }),
      diario: async () => DIARIO_VACIO,
    };
    const informe = await producirInforme(lector, VENTANA, GENERADO);
    expect(informe).toMatchObject({
      version: 1,
      generado: GENERADO.toISOString(),
      ventana: VENTANA,
      intervenciones: { total: 0, valida: true },
      errores_graves: { total: 1 },
      c7: { pares_duplicados: 1 },
    });
  });

  it("no guarda contadores: cada llamada vuelve a leer los orígenes (COUNT al leer, D60)", async () => {
    let lecturas = 0;
    const lector: LectorInforme = {
      base: async () => ({ ...BASE_LIMPIA, paresDuplicados: ++lecturas }),
      cola: async () => COLA_LIMPIA,
      diario: async () => DIARIO_VACIO,
    };
    const primero = await producirInforme(lector, VENTANA, GENERADO);
    const segundo = await producirInforme(lector, VENTANA, GENERADO);
    expect(primero.c7.pares_duplicados).toBe(1);
    expect(segundo.c7.pares_duplicados).toBe(2);
  });
});
