import { describe, expect, it } from "vitest";
import { ejecutarCli } from "../ejecutar";
import { EXIT } from "../cli";
import { baseDatosFalso, dependenciasFalsas, escritorDeCaptura } from "./fakes";

/* Fuentes base_datos desde la CLI: registro desde archivo, descubrimiento y habilitación. */

const FUENTE_BD = {
  name: "bd_crm",
  kind: "base_datos",
  secreto: "bd_crm_lectura",
  esquema: "public",
  limiteFilas: 20,
  tiempoMaxMs: 2000,
  tablas: [
    {
      nombre: "pedidos",
      tieneOrganizationId: true,
      columnas: ["id", "estado", "total"],
      filtros: [{ columna: "estado", operadores: ["igual", "contiene"] }],
    },
  ],
};

function correr(argv: string[], deps: ReturnType<typeof dependenciasFalsas>) {
  const cap = escritorDeCaptura();
  return ejecutarCli(argv, {
    entorno: deps.entorno,
    abrir: async () => ({ deps, cerrar: async () => undefined }),
    escritor: cap.escritor,
  }).then((codigo) => ({ codigo, cap }));
}

describe("ejecutarCli: fuentes base_datos", () => {
  it("registra la fuente desde archivo guardando solo el nombre del secreto", async () => {
    const bd = baseDatosFalso();
    const deps = dependenciasFalsas({ archivos: { "bd.json": JSON.stringify(FUENTE_BD) }, baseDatos: bd });
    const r = await correr(["herramientas", "fuente-bd-registrar", "--archivo", "bd.json"], deps);
    expect(r.codigo).toBe(EXIT.OK);
    expect(r.cap.out.join("\n")).toContain("pnpm agentes herramientas descubrir bd_crm");
    const guardada = deps.fuentes.fuentes[0]!;
    expect(guardada.source.kind).toBe("base_datos");
    expect(guardada.source.secretRefs).toEqual([{ campo: "conexion", secreto: "bd_crm_lectura" }]);
    expect(bd.peticiones[0]).toMatchObject({ secreto: "bd_crm_lectura", esquema: "public", tablas: ["pedidos"] });
  });

  it("rechaza un archivo con cadena de conexión y no guarda nada", async () => {
    const deps = dependenciasFalsas({
      archivos: { "bd.json": JSON.stringify({ ...FUENTE_BD, url: "postgres://usuario:clave@host/db" }) },
      baseDatos: baseDatosFalso(),
    });
    const r = await correr(["herramientas", "fuente-bd-registrar", "--archivo", "bd.json"], deps);
    expect(r.codigo).toBe(EXIT.VALIDACION);
    expect(r.cap.todo()).not.toContain("clave");
    expect(deps.fuentes.fuentes).toHaveLength(0);
  });

  it("no registra si la conexión puede escribir", async () => {
    const deps = dependenciasFalsas({
      archivos: { "bd.json": JSON.stringify(FUENTE_BD) },
      baseDatos: baseDatosFalso({ escritura: ["pedidos:INSERT"] }),
    });
    const r = await correr(["herramientas", "fuente-bd-registrar", "--archivo", "bd.json"], deps);
    expect(r.codigo).toBe(EXIT.VALIDACION);
    expect(r.cap.todo()).toContain("escritura");
    expect(deps.fuentes.fuentes).toHaveLength(0);
  });

  it("si la base no responde, sale con infraestructura (4) y no muestra el mensaje original", async () => {
    const deps = dependenciasFalsas({
      archivos: { "bd.json": JSON.stringify(FUENTE_BD) },
      baseDatos: baseDatosFalso({ falla: true }),
    });
    const r = await correr(["herramientas", "fuente-bd-registrar", "--archivo", "bd.json"], deps);
    expect(r.codigo).toBe(EXIT.INFRAESTRUCTURA);
    expect(r.cap.todo()).not.toMatch(/postgres:|clave/);
    expect(deps.fuentes.fuentes).toHaveLength(0);
  });

  it("fuente-mcp-registrar no acepta fuentes base_datos", async () => {
    const deps = dependenciasFalsas({ archivos: { "bd.json": JSON.stringify(FUENTE_BD) } });
    const r = await correr(["herramientas", "fuente-mcp-registrar", "--archivo", "bd.json"], deps);
    expect(r.codigo).toBe(EXIT.VALIDACION);
    expect(deps.fuentes.fuentes).toHaveLength(0);
  });

  it("descubrir genera una herramienta por tabla, de solo lectura, habilitada", async () => {
    const deps = dependenciasFalsas({
      archivos: { "bd.json": JSON.stringify(FUENTE_BD) },
      baseDatos: baseDatosFalso(),
    });
    await correr(["herramientas", "fuente-bd-registrar", "--archivo", "bd.json"], deps);
    const r = await correr(["herramientas", "descubrir", "bd_crm", "--json"], deps);
    expect(r.codigo).toBe(EXIT.OK);
    const objetos = r.cap.out.map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(objetos).toEqual([
      expect.objectContaining({ tipo: "herramienta", id: "base_datos.pedidos.buscar", soloLectura: true, habilitada: true }),
    ]);
  });

  it("habilitar acepta base_datos.<tabla>.buscar y localiza su fuente", async () => {
    const deps = dependenciasFalsas({
      archivos: { "bd.json": JSON.stringify(FUENTE_BD) },
      baseDatos: baseDatosFalso(),
    });
    await correr(["herramientas", "fuente-bd-registrar", "--archivo", "bd.json"], deps);
    await correr(["herramientas", "descubrir", "bd_crm"], deps);
    await correr(["herramientas", "deshabilitar", "base_datos.pedidos.buscar"], deps);
    expect(deps.fuentes.fuentes[0]!.tools[0]!.enabled).toBe(false);
    const r = await correr(["herramientas", "habilitar", "base_datos.pedidos.buscar"], deps);
    expect(r.codigo).toBe(EXIT.OK);
    expect(deps.fuentes.fuentes[0]!.tools[0]!.enabled).toBe(true);
  });

  it("habilitar una herramienta de base de datos inexistente sale con 5", async () => {
    const deps = dependenciasFalsas({ baseDatos: baseDatosFalso() });
    const r = await correr(["herramientas", "habilitar", "base_datos.nada.buscar"], deps);
    expect(r.codigo).toBe(EXIT.NO_ENCONTRADO);
  });
});
