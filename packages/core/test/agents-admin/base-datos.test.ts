import { describe, expect, it, vi } from "vitest";
import { createToolRegistry } from "../../src/ai/tool-registry";
import { systemTimers } from "../../src/ai/timeout";
import {
  AgentesAdminError,
  ConfigBaseDatos,
  FuenteBdEntrada,
  compilarBusqueda,
  crearProveedorBaseDatos,
  descubrirHerramientas,
  generarHerramientasBaseDatos,
  recortarPorBytes,
  registrarFuente,
  registrarFuenteBaseDatos,
  type BaseDatosPort,
  type EjecutorBaseDatos,
  type InspeccionBd,
} from "../../src";
import { ORG, entorno } from "./fakes";

/* Base falsa con la forma real de la inspección. Las pruebas de integración contra Postgres están en packages/db. */
const INSP_PEDIDOS: InspeccionBd = {
  tablas: [
    {
      nombre: "pedidos",
      existe: true,
      columnas: [
        { nombre: "id", tipo: "entero", legible: true },
        { nombre: "organization_id", tipo: "texto", legible: true },
        { nombre: "estado", tipo: "texto", legible: true },
        { nombre: "total", tipo: "numero", legible: true },
        { nombre: "creado_en", tipo: "fecha", legible: true },
        { nombre: "secreto_interno", tipo: "texto", legible: true },
      ],
    },
    {
      nombre: "catalogo",
      existe: true,
      columnas: [
        { nombre: "codigo", tipo: "texto", legible: true },
        { nombre: "nombre", tipo: "texto", legible: true },
      ],
    },
  ],
  escritura: [],
  superusuario: false,
  bypassRls: false,
};

const CONFIG_BASE = {
  esquema: "public",
  limiteFilas: 50,
  tiempoMaxMs: 2000,
  tablas: [
    {
      nombre: "pedidos",
      tieneOrganizationId: true,
      columnas: ["id", "estado", "total", "creado_en"],
      filtros: [
        { columna: "estado", operadores: ["igual", "contiene"] },
        { columna: "total", operadores: ["rango"] },
        { columna: "creado_en", operadores: ["rango"] },
      ],
    },
    {
      nombre: "catalogo",
      tieneOrganizationId: false,
      columnas: ["codigo", "nombre"],
      filtros: [{ columna: "codigo", operadores: ["igual"] }],
      limiteFilas: 10,
    },
  ],
};

const config = () => ConfigBaseDatos.parse(structuredClone(CONFIG_BASE));

describe("configuración de la lista blanca", () => {
  it("exige el indicador explícito de organización en cada tabla", () => {
    const sinIndicador = structuredClone(CONFIG_BASE) as typeof CONFIG_BASE & { tablas: Array<Record<string, unknown>> };
    delete sinIndicador.tablas[1]!.tieneOrganizationId;
    expect(ConfigBaseDatos.safeParse(sinIndicador).success).toBe(false);
  });

  it("rechaza un filtro sobre una columna que no está en la lista blanca de columnas", () => {
    const malo = structuredClone(CONFIG_BASE);
    malo.tablas[0]!.filtros.push({ columna: "secreto_interno", operadores: ["igual"] });
    expect(ConfigBaseDatos.safeParse(malo).success).toBe(false);
  });

  it("no admite que el modelo filtre por organization_id", () => {
    const malo = structuredClone(CONFIG_BASE);
    malo.tablas[0]!.columnas.push("organization_id");
    malo.tablas[0]!.filtros.push({ columna: "organization_id", operadores: ["igual"] });
    expect(ConfigBaseDatos.safeParse(malo).success).toBe(false);
  });

  it("no admite una cadena de conexión dentro del archivo de registro", () => {
    const resultado = FuenteBdEntrada.safeParse({
      name: "crm_lectura",
      kind: "base_datos",
      secreto: "bd_crm",
      url: "postgres://usuario:clave@host/db",
      tablas: CONFIG_BASE.tablas,
    });
    expect(resultado.success).toBe(false);
  });
});

describe("generación de herramientas", () => {
  it("genera base_datos.<tabla>.buscar, de solo lectura, sin organizationId en el esquema", () => {
    const { herramientas, rechazadas } = generarHerramientasBaseDatos(config(), INSP_PEDIDOS);
    expect(rechazadas).toEqual([]);
    expect(herramientas.map((h) => h.id)).toEqual(["base_datos.pedidos.buscar", "base_datos.catalogo.buscar"]);
    for (const h of herramientas) expect(h.readOnly).toBe(true);
    const pedidos = herramientas[0]!.inputSchema as { properties: Record<string, unknown>; additionalProperties: boolean };
    expect(pedidos.additionalProperties).toBe(false);
    expect(Object.keys(pedidos.properties).sort()).toEqual(
      ["creado_en__desde", "creado_en__hasta", "estado", "estado__contiene", "limite", "total__desde", "total__hasta"].sort(),
    );
    expect(pedidos.properties).not.toHaveProperty("organizationId");
    expect(pedidos.properties).not.toHaveProperty("organization_id");
    // secreto_interno existe en la tabla pero no está en la lista blanca: no es parámetro.
    expect(pedidos.properties).not.toHaveProperty("secreto_interno");
  });

  it("rechaza una tabla que no existe, una columna inexistente y una discrepancia de organización", () => {
    const cfg = config();
    cfg.tablas.push({ nombre: "fantasma", tieneOrganizationId: false, columnas: ["x"], filtros: [] });
    cfg.tablas[1]!.tieneOrganizationId = true; // catálogo no tiene organization_id
    cfg.tablas[0]!.columnas.push("columna_que_no_existe");
    const { herramientas, rechazadas } = generarHerramientasBaseDatos(cfg, INSP_PEDIDOS);
    expect(herramientas).toHaveLength(0);
    const motivos = Object.fromEntries(rechazadas.map((r) => [r.nombre, r.motivo]));
    expect(motivos["base_datos.fantasma.buscar"]).toMatch(/no encontrada/);
    expect(motivos["base_datos.catalogo.buscar"]).toMatch(/tieneOrganizationId: true/);
    expect(motivos["base_datos.pedidos.buscar"]).toMatch(/columna inexistente: columna_que_no_existe/);
  });

  it("rechaza filtros de igualdad sobre tipos no escalares y rango sobre booleanos", () => {
    const insp = structuredClone(INSP_PEDIDOS);
    insp.tablas[0]!.columnas.push({ nombre: "etiquetas", tipo: "otro", legible: true }, { nombre: "activo", tipo: "booleano", legible: true });
    const cfg = config();
    cfg.tablas[0]!.columnas.push("etiquetas", "activo");
    cfg.tablas[0]!.filtros.push({ columna: "etiquetas", operadores: ["igual"] }, { columna: "activo", operadores: ["rango"] });
    const { rechazadas } = generarHerramientasBaseDatos(cfg, insp);
    expect(rechazadas[0]!.motivo).toMatch(/filtro igual no admitido sobre etiquetas/);
    expect(rechazadas[0]!.motivo).toMatch(/filtro rango no admitido sobre activo/);
  });
});

describe("compilación a SQL parametrizado", () => {
  const cfg = config();
  const tabla = cfg.tablas[0]!;
  const maliciosos = ["x' OR '1'='1", "'; DROP TABLE pedidos; --", "OR 1=1", "\" or \"\"=\"", "%_\\"];

  it.each(maliciosos)("trata el valor %s como dato: aparece en los parámetros, nunca en el SQL", (valor) => {
    const { sql, valores } = compilarBusqueda(cfg, tabla, { estado: valor }, ORG);
    expect(sql).not.toContain(valor);
    expect(valores).toContain(valor);
    expect(sql).toMatch(/"estado" = \$1/);
  });

  it("añade la organización del contexto del servidor como parámetro", () => {
    const { sql, valores } = compilarBusqueda(cfg, tabla, { estado: "pagado" }, "org-del-servidor");
    expect(sql).toMatch(/"organization_id" = \$\d+/);
    expect(valores).toContain("org-del-servidor");
  });

  it("no filtra por organización cuando la tabla declara que no la tiene", () => {
    const { sql } = compilarBusqueda(cfg, cfg.tablas[1]!, { codigo: "A1" }, ORG);
    expect(sql).not.toContain("organization_id");
  });

  it("el filtro contiene compara sin distinguir mayúsculas: lower() en la columna y en el valor", () => {
    const { sql, valores } = compilarBusqueda(cfg, tabla, { estado__contiene: "PAG" }, ORG);
    expect(sql).toMatch(/strpos\(lower\(cast\("estado" as text\)\), lower\(\$\d+\)\) > 0/);
    expect(valores).toContain("PAG");
  });

  it("acota el límite al máximo de la tabla aunque el modelo pida más", () => {
    const { valores } = compilarBusqueda(cfg, cfg.tablas[1]!, { limite: 9999 }, ORG);
    expect(valores.at(-1)).toBe(10);
  });

  it("usa solo nombres de la lista blanca entre comillas", () => {
    const { sql } = compilarBusqueda(cfg, tabla, {}, ORG);
    expect(sql.startsWith('select "id", "estado", "total", "creado_en" from "public"."pedidos"')).toBe(true);
  });
});

describe("proveedor de herramientas", () => {
  function proveedorCon(ejecutar: EjecutorBaseDatos, maxResultBytes?: number) {
    return createToolRegistry([crearProveedorBaseDatos({ config: config(), inspeccion: INSP_PEDIDOS, ejecutar, maxResultBytes })], {
      timers: systemTimers,
    });
  }

  it("rechaza argumentos fuera del esquema: columnas no permitidas y organizationId del modelo", async () => {
    const ejecutar = vi.fn(async () => []);
    const registro = proveedorCon(ejecutar);
    const contexto = { organizationId: ORG };
    const porColumna = await registro.call("base_datos.pedidos.buscar", { secreto_interno: "x" }, contexto);
    const porOrg = await registro.call("base_datos.pedidos.buscar", { organizationId: "otra-org" }, contexto);
    expect(porColumna).toMatchObject({ ok: false, code: "INVALID_ARGUMENTS" });
    expect(porOrg).toMatchObject({ ok: false, code: "INVALID_ARGUMENTS" });
    expect(ejecutar).not.toHaveBeenCalled();
  });

  it("ejecuta con la organización del servidor, con el tiempo máximo y devuelve resultado no confiable", async () => {
    const ejecutar = vi.fn(async () => [{ id: 1, estado: "pagado" }]);
    const registro = proveedorCon(ejecutar);
    const salida = await registro.call("base_datos.pedidos.buscar", { estado: "pagado" }, { organizationId: ORG });
    expect(salida.ok).toBe(true);
    if (!salida.ok) return;
    expect(salida.meta.untrusted).toBe(true);
    expect(salida.meta.origen).toBe("base_datos");
    const consulta = ejecutar.mock.calls[0]![0] as { sql: string; valores: unknown[]; tiempoMaxMs: number };
    expect(consulta.tiempoMaxMs).toBe(2000);
    expect(consulta.valores).toContain(ORG);
  });

  it("exige organización si la tabla la tiene", async () => {
    const registro = proveedorCon(async () => []);
    const salida = await registro.call("base_datos.pedidos.buscar", {}, {});
    expect(salida).toMatchObject({ ok: false, code: "CONTEXTO_INCOMPLETO" });
  });

  it("respeta el límite de filas aunque el ejecutor devuelva más", async () => {
    const filas = Array.from({ length: 80 }, (_, i) => ({ id: i }));
    const registro = proveedorCon(async () => filas);
    const salida = await registro.call("base_datos.pedidos.buscar", {}, { organizationId: ORG });
    expect(salida.ok && salida.value.filas.length).toBe(50);
  });

  it("recorta filas por tope de bytes y lo marca", async () => {
    const filas = Array.from({ length: 40 }, (_, i) => ({ id: i, estado: "x".repeat(200) }));
    const registro = proveedorCon(async () => filas, 2000);
    const salida = await registro.call("base_datos.pedidos.buscar", {}, { organizationId: ORG });
    expect(salida.ok).toBe(true);
    if (!salida.ok) return;
    expect(salida.value.truncado).toBe(true);
    expect(salida.value.filas.length).toBeGreaterThan(0);
    expect(salida.value.filas.length).toBeLessThan(40);
    expect(new TextEncoder().encode(JSON.stringify(salida.value)).byteLength).toBeLessThanOrEqual(2000);
  });

  it("aplica el tiempo máximo de la herramienta aunque la base no responda", async () => {
    const lenta: EjecutorBaseDatos = () => new Promise((resolver) => setTimeout(() => resolver([]), 1000));
    const cfg = config();
    cfg.tiempoMaxMs = 100;
    const registro = createToolRegistry(
      [crearProveedorBaseDatos({ config: cfg, inspeccion: INSP_PEDIDOS, ejecutar: lenta })],
      { timers: systemTimers },
    );
    const inicio = Date.now();
    const salida = await registro.call("base_datos.pedidos.buscar", {}, { organizationId: ORG });
    expect(salida).toMatchObject({ ok: false, code: "TOOL_TIMEOUT" });
    expect(Date.now() - inicio).toBeLessThan(900);
  });

  it("no expone herramientas de tablas con problemas de inspección", () => {
    const insp = structuredClone(INSP_PEDIDOS);
    insp.tablas[1]!.existe = false;
    const registro = createToolRegistry(
      [crearProveedorBaseDatos({ config: config(), inspeccion: insp, ejecutar: async () => [] })],
      { timers: systemTimers },
    );
    expect(registro.list().map((d) => d.id)).toEqual(["base_datos.pedidos.buscar"]);
  });
});

describe("recortarPorBytes", () => {
  it("devuelve todo si cabe", () => {
    const r = recortarPorBytes("t", [{ a: 1 }], 1000);
    expect(r).toEqual({ tabla: "t", filas: [{ a: 1 }], truncado: false });
  });
});

/* ------------------------------------------------------------------ */
/*  Registro y descubrimiento                                         */
/* ------------------------------------------------------------------ */

function puertoBd(insp: InspeccionBd | Error): { port: BaseDatosPort; inspeccionar: ReturnType<typeof vi.fn> } {
  const inspeccionar = vi.fn(async () => {
    if (insp instanceof Error) throw insp;
    return structuredClone(insp);
  });
  return { port: { inspeccionar }, inspeccionar };
}

const ARCHIVO = {
  name: "crm_lectura",
  kind: "base_datos",
  secreto: "bd_crm_lectura",
  esquema: "public",
  limiteFilas: 50,
  tiempoMaxMs: 2000,
  tablas: CONFIG_BASE.tablas,
};

describe("registrarFuenteBaseDatos", () => {
  it("registra una fuente de solo lectura guardando el nombre del secreto, no un valor", async () => {
    const e = entorno();
    const { port } = puertoBd(INSP_PEDIDOS);
    const salida = await registrarFuenteBaseDatos(ORG, ARCHIVO, { tools: e.deps.tools, bd: port });
    expect(salida).toEqual({ fuente: "crm_lectura", creada: true, herramientas: 0 });
    const guardada = e.fuentes.repo.fuentes.get("crm_lectura")!;
    expect(guardada.source.secretRefs).toEqual([{ campo: "conexion", secreto: "bd_crm_lectura" }]);
    expect(JSON.stringify(guardada.source.config)).not.toMatch(/postgres|password|clave/i);
  });

  it("rechaza si el usuario puede escribir, y no guarda nada", async () => {
    const e = entorno();
    const { port } = puertoBd({ ...INSP_PEDIDOS, escritura: ["pedidos:INSERT"] });
    const error = await registrarFuenteBaseDatos(ORG, ARCHIVO, { tools: e.deps.tools, bd: port }).catch((x) => x);
    expect(error).toBeInstanceOf(AgentesAdminError);
    expect(error.codigo).toBe("FUENTE_BD_NO_SOLO_LECTURA");
    expect(e.fuentes.repo.saveSource).not.toHaveBeenCalled();
  });

  it("rechaza superusuarios y usuarios con BYPASSRLS", async () => {
    for (const insp of [{ ...INSP_PEDIDOS, superusuario: true }, { ...INSP_PEDIDOS, bypassRls: true }]) {
      const e = entorno();
      const { port } = puertoBd(insp);
      await expect(registrarFuenteBaseDatos(ORG, ARCHIVO, { tools: e.deps.tools, bd: port })).rejects.toMatchObject({
        codigo: "FUENTE_BD_NO_SOLO_LECTURA",
      });
    }
  });

  it("rechaza una lista blanca que no coincide con la base", async () => {
    const e = entorno();
    const cfg = structuredClone(ARCHIVO);
    cfg.tablas[0]!.columnas.push("no_existe");
    const { port } = puertoBd(INSP_PEDIDOS);
    await expect(registrarFuenteBaseDatos(ORG, cfg, { tools: e.deps.tools, bd: port })).rejects.toMatchObject({
      codigo: "FUENTE_INVALIDA",
    });
    expect(e.fuentes.repo.saveSource).not.toHaveBeenCalled();
  });

  it("no revela el mensaje de conexión si la base no responde", async () => {
    const e = entorno();
    const { port } = puertoBd(new Error("password authentication failed for user bd_crm_lectura, URL postgres://u:clave@h"));
    const error = await registrarFuenteBaseDatos(ORG, ARCHIVO, { tools: e.deps.tools, bd: port }).catch((x) => x);
    expect(error.codigo).toBe("FUENTE_BD_NO_VERIFICADA");
    expect(error.message).not.toMatch(/clave|password|postgres:/);
  });

  it("no admite dos fuentes base_datos en la misma organización", async () => {
    const e = entorno();
    const { port } = puertoBd(INSP_PEDIDOS);
    await registrarFuenteBaseDatos(ORG, ARCHIVO, { tools: e.deps.tools, bd: port });
    await expect(
      registrarFuenteBaseDatos(ORG, { ...ARCHIVO, name: "otra_fuente" }, { tools: e.deps.tools, bd: port }),
    ).rejects.toMatchObject({ codigo: "FUENTE_INVALIDA" });
  });

  it("el registro genérico no crea fuentes base_datos sin verificarlas", async () => {
    const e = entorno();
    await expect(registrarFuente(ORG, { name: "crm_lectura", kind: "base_datos", config: {} }, e.deps)).rejects.toMatchObject({
      codigo: "FUENTE_INVALIDA",
    });
  });
});

describe("descubrirHerramientas para base_datos", () => {
  it("genera las herramientas desde la configuración y las guarda habilitadas", async () => {
    const e = entorno();
    const { port } = puertoBd(INSP_PEDIDOS);
    await registrarFuenteBaseDatos(ORG, ARCHIVO, { tools: e.deps.tools, bd: port });
    const resultado = await descubrirHerramientas(ORG, "crm_lectura", { tools: e.deps.tools, discovery: e.deps.discovery, bd: port });
    expect(resultado.herramientas.map((h) => [h.id, h.readOnly, h.habilitada])).toEqual([
      ["base_datos.pedidos.buscar", true, true],
      ["base_datos.catalogo.buscar", true, true],
    ]);
    expect(e.descubrir).not.toHaveBeenCalled();
  });

  it("no guarda nada si la base tiene permisos de escritura en el momento de descubrir", async () => {
    const e = entorno();
    const { port } = puertoBd(INSP_PEDIDOS);
    await registrarFuenteBaseDatos(ORG, ARCHIVO, { tools: e.deps.tools, bd: port });
    const despues = puertoBd({ ...INSP_PEDIDOS, escritura: ["esquema:CREATE"] });
    await expect(descubrirHerramientas(ORG, "crm_lectura", { tools: e.deps.tools, discovery: e.deps.discovery, bd: despues.port })).rejects.toMatchObject({
      codigo: "FUENTE_BD_NO_SOLO_LECTURA",
    });
    expect(e.fuentes.repo.fuentes.get("crm_lectura")!.tools).toHaveLength(0);
  });

  it("una columna eliminada de la base deja la herramienta fuera, con motivo", async () => {
    const e = entorno();
    const { port } = puertoBd(INSP_PEDIDOS);
    await registrarFuenteBaseDatos(ORG, ARCHIVO, { tools: e.deps.tools, bd: port });
    const sinColumna = structuredClone(INSP_PEDIDOS);
    sinColumna.tablas[0]!.columnas = sinColumna.tablas[0]!.columnas.filter((c) => c.nombre !== "estado");
    const despues = puertoBd(sinColumna);
    const resultado = await descubrirHerramientas(ORG, "crm_lectura", { tools: e.deps.tools, discovery: e.deps.discovery, bd: despues.port });
    expect(resultado.herramientas.map((h) => h.id)).toEqual(["base_datos.catalogo.buscar"]);
    expect(resultado.rechazadas).toEqual([expect.objectContaining({ nombre: "base_datos.pedidos.buscar" })]);
  });
});
