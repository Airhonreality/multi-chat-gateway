import { describe, expect, it } from "vitest";
import { ejecutarCli } from "../ejecutar";
import { EXIT } from "../cli";
import { dependenciasFalsas, descubrimientoFalso, escritorDeCaptura, proveedoresFalsos } from "./fakes";
import type { UnidadAgentes } from "../../../packages/core/src/agents-admin/ports";

/* Documentos de ejemplo, válidos salvo que se indique. */

const AGENTE = {
  id: "clasificador",
  nombre: "Clasificador",
  modelo: { conexionId: "openrouter", rol: "analyzer", nombreModelo: "vendor/modelo-claude" },
  instrucciones: "Clasifica el mensaje: {{entrada.texto}}",
  fuentes: [],
  herramientas: [],
  salida: [{ tipo: "opciones", nombre: "intencion", requerido: true, opciones: ["compra", "soporte"] }],
  maxPasos: 1,
  timeoutLlamadaMs: 5000,
};

const FLUJO = {
  id: "atencion",
  nombre: "Atención",
  entrada: "clasificar",
  nodos: [{ id: "clasificar", agenteId: "clasificador", final: true }],
  aristas: [],
  presupuestoMs: 10000,
};

const FLUJO_CICLO = {
  id: "ciclo",
  nombre: "Ciclo",
  entrada: "a",
  nodos: [
    { id: "a", agenteId: "clasificador", final: false },
    { id: "b", agenteId: "clasificador", final: true },
  ],
  aristas: [
    { desde: "a", hacia: "b" },
    { desde: "b", hacia: "a" },
  ],
  presupuestoMs: 10000,
};

const DOCUMENTO = { agentes: [AGENTE], flujos: [FLUJO] };

const FUENTE_MCP = {
  name: "docs",
  kind: "mcp",
  config: {
    transporte: "http",
    url: "https://docs.example.test/mcp",
    cabeceras: [{ cabecera: "Authorization", desdeEntorno: "DOCS_TOKEN" }],
  },
};

/** Ejecuta la CLI con dependencias falsas. Si se pasa `entorno`, sustituye el de las dependencias. */
function correr(argv: string[], deps: ReturnType<typeof dependenciasFalsas>, entorno?: Record<string, string | undefined>) {
  const cap = escritorDeCaptura();
  let cerrado = false;
  const dependencias = entorno === undefined ? deps : { ...deps, entorno };
  return ejecutarCli(argv, {
    entorno: dependencias.entorno,
    abrir: async () => ({
      deps: dependencias,
      cerrar: async () => {
        cerrado = true;
      },
    }),
    escritor: cap.escritor,
  }).then((codigo) => ({ codigo, cap, cerrado: () => cerrado }));
}

describe("ejecutarCli: ayuda y uso", () => {
  it("--ayuda global sale con 0 y lista los grupos", async () => {
    const { codigo, cap } = await correr(["--ayuda"], dependenciasFalsas());
    expect(codigo).toBe(EXIT.OK);
    expect(cap.out.join("\n")).toContain("proveedores");
    expect(cap.out.join("\n")).toContain("aplicar");
  });

  it("sin argumentos la ayuda sale con 2 por uso incorrecto", async () => {
    const { codigo, cap } = await correr([], dependenciasFalsas());
    expect(codigo).toBe(EXIT.USO);
    expect(cap.err.join("\n")).toContain("Uso: pnpm agentes");
  });

  it("ayuda de acción con ejemplos", async () => {
    const { codigo, cap } = await correr(["proveedores", "modelos", "--ayuda"], dependenciasFalsas());
    expect(codigo).toBe(EXIT.OK);
    expect(cap.out.join("\n")).toContain("--buscar");
    expect(cap.out.join("\n")).toContain("pnpm agentes proveedores modelos openrouter");
  });

  it("uso incorrecto con --json devuelve un objeto ok:false por la salida estándar", async () => {
    const { codigo, cap } = await correr(["agentes", "ver", "--json"], dependenciasFalsas());
    expect(codigo).toBe(EXIT.USO);
    expect(cap.out.map((l) => JSON.parse(l))).toEqual([
      expect.objectContaining({ ok: false, codigo: "USO", salida: 2 }),
    ]);
  });
});

describe("ejecutarCli: agentes y flujos", () => {
  it("publicar un agente la primera vez crea la versión 1; repetirlo no crea versión (idempotente)", async () => {
    const deps = dependenciasFalsas({ archivos: { "a.json": JSON.stringify(AGENTE) } });
    const primera = await correr(["agentes", "publicar", "--archivo", "a.json"], deps);
    expect(primera.codigo).toBe(EXIT.OK);
    expect(primera.cap.out.join("\n")).toContain("versión 1 publicada");

    const segunda = await correr(["agentes", "publicar", "--archivo", "a.json", "--json"], deps);
    expect(segunda.codigo).toBe(EXIT.OK);
    expect(segunda.cap.out.map((l) => JSON.parse(l))).toEqual([
      expect.objectContaining({ ok: true, tipo: "agente", slug: "clasificador", version: 1, creada: false }),
    ]);
    expect(deps.agentes.filas[0]?.versiones).toHaveLength(1);
  });

  it("publicar un agente con cambios crea la versión siguiente", async () => {
    const deps = dependenciasFalsas({
      archivos: { "a.json": JSON.stringify(AGENTE), "b.json": JSON.stringify({ ...AGENTE, instrucciones: "Otra instrucción" }) },
    });
    await correr(["agentes", "publicar", "--archivo", "a.json"], deps);
    const r = await correr(["agentes", "publicar", "--archivo", "b.json"], deps);
    expect(r.cap.out.join("\n")).toContain("versión 2 publicada");
  });

  it("un agente con una herramienta inexistente falla con HERRAMIENTA_INEXISTENTE y código 3 sin escribir", async () => {
    const malo = { ...AGENTE, herramientas: ["interna.no_existe"] };
    const deps = dependenciasFalsas({ archivos: { "m.json": JSON.stringify(malo) } });
    const r = await correr(["agentes", "publicar", "--archivo", "m.json", "--json"], deps);
    expect(r.codigo).toBe(EXIT.VALIDACION);
    const salida = JSON.parse(r.cap.out[0] as string);
    expect(salida).toMatchObject({ ok: false, codigo: "HERRAMIENTA_INEXISTENTE", salida: 3 });
    expect(salida.problemas[0]).toMatchObject({ codigo: "HERRAMIENTA_INEXISTENTE" });
    expect(deps.agentes.filas).toHaveLength(0);
  });

  it("un archivo que no existe es uso incorrecto (2) y un JSON mal formado es validación (3)", async () => {
    const deps = dependenciasFalsas({ archivos: { "roto.json": "{ no es json" } });
    expect((await correr(["agentes", "publicar", "--archivo", "no-existe.json"], deps)).codigo).toBe(EXIT.USO);
    const roto = await correr(["agentes", "publicar", "--archivo", "roto.json"], deps);
    expect(roto.codigo).toBe(EXIT.VALIDACION);
    expect(roto.cap.err.join("\n")).toContain("no es JSON válido");
  });

  it("ver un agente inexistente sale con 5", async () => {
    const r = await correr(["agentes", "ver", "fantasma"], dependenciasFalsas());
    expect(r.codigo).toBe(EXIT.NO_ENCONTRADO);
    expect(r.cap.err.join("\n")).toContain("AGENTE_NO_ENCONTRADO");
  });

  it("un flujo con ciclo se rechaza con FLUJO_INVALIDO y código 3", async () => {
    const deps = dependenciasFalsas({
      archivos: { "agente.json": JSON.stringify(AGENTE), "ciclo.json": JSON.stringify(FLUJO_CICLO) },
    });
    await correr(["agentes", "publicar", "--archivo", "agente.json"], deps);
    const r = await correr(["flujos", "publicar", "--archivo", "ciclo.json", "--json"], deps);
    expect(r.codigo).toBe(EXIT.VALIDACION);
    const salida = JSON.parse(r.cap.out[0] as string);
    expect(salida.codigo).toBe("FLUJO_INVALIDO");
    expect(salida.problemas.length).toBeGreaterThan(0);
    expect(deps.flujos.filas).toHaveLength(0);
  });

  it("publicar un flujo que referencia un agente no publicado falla con código 3", async () => {
    const deps = dependenciasFalsas({ archivos: { "f.json": JSON.stringify(FLUJO) } });
    const r = await correr(["flujos", "publicar", "--archivo", "f.json", "--json"], deps);
    expect(r.codigo).toBe(EXIT.VALIDACION);
    expect(JSON.parse(r.cap.out[0] as string).problemas[0]).toMatchObject({ codigo: "AGENTE_NO_ENCONTRADO" });
  });
});

describe("ejecutarCli: aplicar con unidad de trabajo que falla", () => {
  it("un fallo en el tercer elemento sale con 4 y nombra el elemento; no se aplica nada más", async () => {
    const tres = {
      agentes: ["uno", "dos", "tres"].map((id) => ({ ...AGENTE, id, nombre: `Agente ${id}` })),
      flujos: [],
      fuentes: [],
    };
    let deps: ReturnType<typeof dependenciasFalsas> | undefined;
    // Unidad falsa: la escritura 3 falla. Sin reversión en memoria: aquí solo se comprueba la traducción.
    const unidad: UnidadAgentes = {
      ejecutar: async (_org, fn) => {
        const base = deps!.admin;
        let n = 0;
        return fn({
          ...base,
          agents: {
            ...base.agents,
            create: async (org, input) => {
              n += 1;
              if (n === 3) throw new Error("fallo inyectado");
              return base.agents.create(org, input);
            },
          },
        });
      },
    };
    deps = dependenciasFalsas({ archivos: { "doc.json": JSON.stringify(tres) }, admin: { unidad } });
    const r = await correr(["aplicar", "doc.json", "--ejecutar", "--json"], deps);
    expect(r.codigo).toBe(EXIT.INFRAESTRUCTURA);
    const error = r.cap.out.map((l) => JSON.parse(l)).at(-1);
    expect(error).toMatchObject({
      ok: false,
      codigo: "APLICACION_FALLIDA",
      salida: EXIT.INFRAESTRUCTURA,
      problemas: [expect.objectContaining({ codigo: "APLICACION_FALLIDA", mensaje: "agente tres: fallo inyectado" })],
    });
  });
});

describe("ejecutarCli: aplicar", () => {
  it("dry-run muestra el plan y no escribe nada", async () => {
    const deps = dependenciasFalsas({ archivos: { "doc.json": JSON.stringify(DOCUMENTO) } });
    const r = await correr(["aplicar", "doc.json"], deps);
    expect(r.codigo).toBe(EXIT.OK);
    expect(r.cap.out.join("\n")).toContain("Plan (dry-run): no se ha escrito nada");
    expect(deps.agentes.filas).toHaveLength(0);
    expect(deps.flujos.filas).toHaveLength(0);
  });

  it("con --ejecutar aplica y una segunda vez no crea versiones nuevas", async () => {
    const deps = dependenciasFalsas({ archivos: { "doc.json": JSON.stringify(DOCUMENTO) } });
    const primera = await correr(["aplicar", "doc.json", "--ejecutar", "--json"], deps);
    expect(primera.codigo).toBe(EXIT.OK);
    const resumen1 = primera.cap.out.map((l) => JSON.parse(l)).at(-1);
    expect(resumen1).toMatchObject({ tipo: "resumen", modo: "aplicar", tieneErrores: false, ejecutado: true });
    expect(deps.agentes.filas[0]?.versiones).toHaveLength(1);
    expect(deps.flujos.filas[0]?.versiones).toHaveLength(1);

    const segunda = await correr(["aplicar", "doc.json", "--ejecutar", "--json"], deps);
    expect(segunda.codigo).toBe(EXIT.OK);
    const lineas = segunda.cap.out.map((l) => JSON.parse(l));
    expect(lineas.filter((l) => l.tipo !== "resumen").every((l) => l.accion === "sin_cambios")).toBe(true);
    expect(deps.agentes.filas[0]?.versiones).toHaveLength(1);
    expect(deps.flujos.filas[0]?.versiones).toHaveLength(1);
  });

  it("con errores en el plan sale con 3 y no aplica ningún elemento, ni los válidos", async () => {
    const roto = { ...DOCUMENTO, flujos: [FLUJO_CICLO] };
    const deps = dependenciasFalsas({ archivos: { "roto.json": JSON.stringify(roto) } });
    const r = await correr(["aplicar", "roto.json", "--ejecutar"], deps);
    expect(r.codigo).toBe(EXIT.VALIDACION);
    expect(r.cap.out.join("\n")).toContain("El plan tiene errores. No se ha aplicado nada.");
    expect(deps.agentes.filas).toHaveLength(0);
    expect(deps.flujos.filas).toHaveLength(0);
  });

  it("una fuente MCP con cabecera literal se rechaza sin escribir y sin mostrar el valor", async () => {
    const literal = { ...FUENTE_MCP, config: { ...FUENTE_MCP.config, cabeceras: { Authorization: "Bearer SECRETO-LITERAL-987" } } };
    const deps = dependenciasFalsas({ archivos: { "f.json": JSON.stringify({ fuentes: [literal] }) } });
    const r = await correr(["aplicar", "f.json", "--ejecutar", "--json"], deps);
    expect(r.codigo).toBe(EXIT.VALIDACION);
    expect(r.cap.out.join("\n")).not.toContain("SECRETO-LITERAL-987");
    expect(deps.fuentes.fuentes).toHaveLength(0);
  });
});

describe("ejecutarCli: herramientas", () => {
  const herramientasDocs = [
    { id: "mcp.docs.buscar", inputSchema: { type: "object", properties: { q: { type: "string" } } }, readOnly: true },
    { id: "mcp.docs.escribir", inputSchema: { type: "object" }, readOnly: false },
  ];

  it("registra una fuente MCP desde archivo, sin valores literales", async () => {
    const deps = dependenciasFalsas({ archivos: { "docs.json": JSON.stringify(FUENTE_MCP) }, entorno: {} });
    const r = await correr(["herramientas", "fuente-mcp-registrar", "--archivo", "docs.json"], deps);
    expect(r.codigo).toBe(EXIT.OK);
    expect(r.cap.out.join("\n")).toContain("Variables de entorno necesarias");
    expect(deps.fuentes.fuentes[0]?.source.name).toBe("docs");
  });

  it("descubrir pasa al adaptador la configuración guardada (con referencias), sustituye herramientas y habilita solo las de lectura", async () => {
    const recibidas: Array<Record<string, unknown>> = [];
    const deps = dependenciasFalsas({
      archivos: { "docs.json": JSON.stringify(FUENTE_MCP) },
      discovery: descubrimientoFalso(herramientasDocs, recibidas),
      entorno: { DOCS_TOKEN: "TOKEN-PRUEBA-XYZ" },
    });
    await correr(["herramientas", "fuente-mcp-registrar", "--archivo", "docs.json"], deps);
    const r = await correr(["herramientas", "descubrir", "docs", "--json"], deps, { DOCS_TOKEN: "TOKEN-PRUEBA-XYZ" });
    expect(r.codigo).toBe(EXIT.OK);
    // El grupo pasa la configuración guardada; la resolución del valor es del adaptador (contexto.ts).
    expect(JSON.stringify(recibidas[0])).toContain("desdeEntorno");
    expect(JSON.stringify(recibidas[0])).not.toContain("TOKEN-PRUEBA-XYZ");
    expect(r.cap.out.join("\n")).not.toContain("TOKEN-PRUEBA-XYZ");
    expect(deps.fuentes.fuentes[0]?.source.config).toEqual(FUENTE_MCP.config);
    const objetos = r.cap.out.map((l) => JSON.parse(l));
    expect(objetos).toEqual([
      expect.objectContaining({ tipo: "herramienta", id: "mcp.docs.buscar", soloLectura: true, habilitada: true }),
      expect.objectContaining({ tipo: "herramienta", id: "mcp.docs.escribir", soloLectura: false, habilitada: false }),
    ]);
  });

  it("descubrir sin la variable de entorno sale con 4 y no conecta", async () => {
    let llamadas = 0;
    const deps = dependenciasFalsas({
      archivos: { "docs.json": JSON.stringify(FUENTE_MCP) },
      discovery: {
        descubrir: async () => {
          llamadas++;
          return [];
        },
      },
    });
    await correr(["herramientas", "fuente-mcp-registrar", "--archivo", "docs.json"], deps);
    const r = await correr(["herramientas", "descubrir", "docs"], deps, {});
    expect(r.codigo).toBe(EXIT.INFRAESTRUCTURA);
    expect(r.cap.err.join("\n")).toContain("VARIABLES_FALTANTES");
    expect(r.cap.err.join("\n")).toContain("DOCS_TOKEN");
    expect(llamadas).toBe(0);
  });

  it("un fallo de conexión al descubrir es infraestructura (4) y la fuente no cambia", async () => {
    const deps = dependenciasFalsas({
      archivos: { "docs.json": JSON.stringify(FUENTE_MCP) },
      discovery: descubrimientoFalso(new Error("conexión rechazada")),
    });
    await correr(["herramientas", "fuente-mcp-registrar", "--archivo", "docs.json"], deps);
    const r = await correr(["herramientas", "descubrir", "docs", "--json"], deps, { DOCS_TOKEN: "x-valor-prueba" });
    expect(r.codigo).toBe(EXIT.INFRAESTRUCTURA);
    expect(JSON.parse(r.cap.out[0] as string)).toMatchObject({ codigo: "FUENTE_DESCUBRIMIENTO_FALLIDO", salida: 4 });
    expect(deps.fuentes.fuentes[0]?.tools).toHaveLength(0);
  });

  it("habilitar una herramienta de escritura sale con 3; una inexistente con 5; una fuente inexistente con 5", async () => {
    const deps = dependenciasFalsas({
      archivos: { "docs.json": JSON.stringify(FUENTE_MCP) },
      discovery: descubrimientoFalso(herramientasDocs),
      entorno: { DOCS_TOKEN: "x-valor-prueba" },
    });
    await correr(["herramientas", "fuente-mcp-registrar", "--archivo", "docs.json"], deps);
    await correr(["herramientas", "descubrir", "docs"], deps, { DOCS_TOKEN: "x-valor-prueba" });

    expect((await correr(["herramientas", "habilitar", "mcp.docs.escribir"], deps)).codigo).toBe(EXIT.VALIDACION);
    expect((await correr(["herramientas", "habilitar", "mcp.docs.no_existe"], deps)).codigo).toBe(EXIT.NO_ENCONTRADO);
    expect((await correr(["herramientas", "habilitar", "mcp.otra.buscar"], deps)).codigo).toBe(EXIT.NO_ENCONTRADO);
  });

  it("habilitar y deshabilitar una herramienta de solo lectura cambian su estado", async () => {
    const deps = dependenciasFalsas({
      archivos: { "docs.json": JSON.stringify(FUENTE_MCP) },
      discovery: descubrimientoFalso(herramientasDocs),
      entorno: { DOCS_TOKEN: "x-valor-prueba" },
    });
    await correr(["herramientas", "fuente-mcp-registrar", "--archivo", "docs.json"], deps);
    await correr(["herramientas", "descubrir", "docs"], deps, { DOCS_TOKEN: "x-valor-prueba" });
    const off = await correr(["herramientas", "deshabilitar", "mcp.docs.buscar", "--json"], deps);
    expect(JSON.parse(off.cap.out[0] as string)).toMatchObject({ ok: true, tipo: "herramienta", habilitada: false });
    const on = await correr(["herramientas", "habilitar", "mcp.docs.buscar", "--json"], deps);
    expect(JSON.parse(on.cap.out[0] as string)).toMatchObject({ ok: true, habilitada: true });
  });

  it("un id que no es de fuente MCP es uso incorrecto (2)", async () => {
    const r = await correr(["herramientas", "habilitar", "interna.catalog_search"], dependenciasFalsas());
    expect(r.codigo).toBe(EXIT.USO);
  });

  it("fuente-mcp-registrar con una cabecera literal sale con 3 sin mostrar el valor", async () => {
    const literal = { ...FUENTE_MCP, config: { ...FUENTE_MCP.config, cabeceras: { Authorization: "Bearer SECRETO-LITERAL-555" } } };
    const deps = dependenciasFalsas({ archivos: { "l.json": JSON.stringify(literal) } });
    const r = await correr(["herramientas", "fuente-mcp-registrar", "--archivo", "l.json"], deps);
    expect(r.codigo).toBe(EXIT.VALIDACION);
    expect(r.cap.err.join("\n") + r.cap.out.join("\n")).not.toContain("SECRETO-LITERAL-555");
  });

  it("fuentes-listar muestra las fuentes con sus herramientas habilitadas", async () => {
    const deps = dependenciasFalsas({
      archivos: { "docs.json": JSON.stringify(FUENTE_MCP) },
      discovery: descubrimientoFalso(herramientasDocs),
      entorno: { DOCS_TOKEN: "x-valor-prueba" },
    });
    await correr(["herramientas", "fuente-mcp-registrar", "--archivo", "docs.json"], deps);
    await correr(["herramientas", "descubrir", "docs"], deps, { DOCS_TOKEN: "x-valor-prueba" });
    const r = await correr(["herramientas", "fuentes-listar", "--json"], deps);
    expect(r.cap.out.map((l) => JSON.parse(l))).toEqual([
      expect.objectContaining({ tipo: "fuente", nombre: "docs", origen: "mcp", herramientas: 2, herramientasHabilitadas: 1 }),
    ]);
  });
});

describe("ejecutarCli: proveedores", () => {
  it("listar muestra las conexiones con el nombre del secreto y marca la activa, sin claves", async () => {
    const r = await correr(["proveedores", "listar", "--json"], dependenciasFalsas());
    expect(r.codigo).toBe(EXIT.OK);
    expect(r.cap.out.map((l) => JSON.parse(l))).toEqual([
      expect.objectContaining({ ok: true, tipo: "proveedor", id: "openrouter", secreto: "ai.openrouter.api_key", activa: true }),
    ]);
  });

  it("probar una conexión que no existe sale con 5", async () => {
    const r = await correr(["proveedores", "probar", "no-existe"], dependenciasFalsas());
    expect(r.codigo).toBe(EXIT.NO_ENCONTRADO);
  });

  it("probar con fallo del proveedor sale con 4 y su texto fijo", async () => {
    const deps = dependenciasFalsas({ proveedores: proveedoresFalsos({ fallaProbar: true }) });
    const r = await correr(["proveedores", "probar", "openrouter"], deps);
    expect(r.codigo).toBe(EXIT.INFRAESTRUCTURA);
    expect(r.cap.err.join("\n")).toContain("PROVEEDOR_NO_RESPONDE");
  });

  it("probar correcto sale con 0", async () => {
    const r = await correr(["proveedores", "probar", "openrouter", "--modelo", "vendor/modelo-claude"], dependenciasFalsas());
    expect(r.codigo).toBe(EXIT.OK);
    expect(r.cap.out.join("\n")).toContain("La conexión responde");
  });

  it("modelos filtra por texto y por soporte de herramientas", async () => {
    const r = await correr(["proveedores", "modelos", "openrouter", "--buscar", "CLAUDE", "--con-herramientas", "--json"], dependenciasFalsas());
    expect(r.cap.out.map((l) => JSON.parse(l))).toEqual([
      expect.objectContaining({ tipo: "modelo", id: "vendor/modelo-claude", herramientas: true }),
    ]);
  });
});

describe("ejecutarCli: infraestructura", () => {
  it("si no se puede abrir la base, sale con 4 y no muestra la URL ni la clave maestra", async () => {
    const url = "postgres://usuario:CLAVE-DE-BASE@host:5432/db";
    const master = "bWFzdGVyLWtleS1wcnVlYmEtMzItYnl0ZXMtYXFx";
    const cap = escritorDeCaptura();
    const codigo = await ejecutarCli(["agentes", "listar", "--json"], {
      entorno: { DATABASE_URL: url, ENCRYPTION_MASTER_KEY: master },
      abrir: async () => {
        throw new Error(`no conecta a ${url} con ${master}`);
      },
      escritor: cap.escritor,
    });
    expect(codigo).toBe(EXIT.INFRAESTRUCTURA);
    const todo = cap.todo();
    expect(todo).not.toContain("CLAVE-DE-BASE");
    expect(todo).not.toContain(master);
    expect(todo).toContain("[oculto]");
  });

  it("libera la conexión al terminar, también cuando la acción falla", async () => {
    const r = await correr(["agentes", "ver", "fantasma"], dependenciasFalsas());
    expect(r.codigo).toBe(EXIT.NO_ENCONTRADO);
    expect(r.cerrado()).toBe(true);
  });
});
