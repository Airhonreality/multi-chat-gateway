/*
 * Integración de `pnpm agentes` contra Postgres real. La CLI se ejecuta como proceso (tsx
 * scripts/agentes.ts) y habla con una base temporal creada en el mismo servidor de DATABASE_URL
 * (contenedor docker local). Las versiones son inmutables por trigger, así que la base temporal se
 * borra entera al final en lugar de limpiar filas. Sin DATABASE_URL, estas pruebas se omiten.
 *
 * Servidor MCP: el de prueba de packages/mcp-client, en 127.0.0.1. Sin red externa.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, expect, it } from "vitest";
import { createPgTestDatabase, describePg, type PgTestDatabase } from "../../../packages/db/test/pg-helpers";
import { InstanceRepository } from "../../../packages/db/src/instance-repo";
import { arrancarServidorHttp, type ServidorHttpPrueba } from "../../../packages/mcp-client/test/fixtures/servidor-http";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const TSX = path.join(REPO_ROOT, "node_modules/.bin/tsx");
const CLI = path.join(REPO_ROOT, "scripts/agentes.ts");
const TOKEN_MCP = "TOKEN-FICTICIO-INTEGRACION-AGENTES";
const FUENTE = "prueba_mcp";

interface Salida {
  codigo: number;
  out: string;
  err: string;
}

/** Ejecuta la CLI real. El entorno del hijo lleva la base temporal y una clave maestra efímera. */
function cli(args: string[], entorno: Record<string, string>): Promise<Salida> {
  return new Promise((resolver, rechazar) => {
    const hijo = spawn(TSX, [CLI, ...args], { cwd: REPO_ROOT, env: { ...process.env, ...entorno } });
    let out = "";
    let err = "";
    hijo.stdout.on("data", (d: Buffer) => (out += d.toString("utf8")));
    hijo.stderr.on("data", (d: Buffer) => (err += d.toString("utf8")));
    hijo.on("error", rechazar);
    hijo.on("close", (codigo) => resolver({ codigo: codigo ?? -1, out, err }));
  });
}

/** Código de salida, o el código seguido del mensaje de la CLI si no es 0 (para que el fallo se explique). */
function codigoCon(salida: Salida): number | string {
  return salida.codigo === 0 ? 0 : `${salida.codigo}: ${(salida.err || salida.out).trim()}`;
}

/** Líneas JSON de la salida estándar. */
function objetos(salida: Salida): Array<Record<string, unknown>> {
  return salida.out
    .split("\n")
    .filter((l) => l.trim().startsWith("{"))
    .map((l) => JSON.parse(l) as Record<string, unknown>);
}

describePg("pnpm agentes contra Postgres real", () => {
  let pgt: PgTestDatabase;
  let mcp: ServidorHttpPrueba;
  let entorno: Record<string, string>;
  let dir: string;

  beforeAll(async () => {
    pgt = await createPgTestDatabase();
    const instancia = new InstanceRepository(pgt.client.db);
    await instancia.ensureInstallation(1);
    const propietario = await instancia.createOwner({
      organizationName: "Organización de prueba agentes",
      timezone: "Europe/Madrid",
      email: `agentes-${randomUUID()}@prueba.invalid`,
      name: "Operador de prueba",
      passwordHash: "hash-de-prueba-no-real",
    });
    // Conexión de proveedor de solo lectura: el secreto no existe, y `proveedores listar` no lo lee.
    await instancia.setSetting(
      "ai_connections",
      {
        connections: [
          {
            id: "openrouter",
            name: "OpenRouter",
            preset: "openrouter",
            baseUrl: "https://openrouter.ai/api/v1",
            secretName: "ai.openrouter.api_key",
            createdAt: new Date().toISOString(),
          },
        ],
      },
      propietario.membershipId,
    );
    mcp = await arrancarServidorHttp(TOKEN_MCP);
    entorno = {
      DATABASE_URL: pgt.url,
      ENCRYPTION_MASTER_KEY: randomBytes(32).toString("base64"),
      DOCS_TOKEN: `Bearer ${TOKEN_MCP}`,
    };
    dir = mkdtempSync(path.join(tmpdir(), "agentes-integracion-"));
  }, 120_000);

  afterAll(async () => {
    await mcp?.cerrar();
    await pgt?.dispose();
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  const archivo = (nombre: string, contenido: unknown) => {
    const ruta = path.join(dir, nombre);
    writeFileSync(ruta, JSON.stringify(contenido, null, 2));
    return ruta;
  };

  const agente = (instrucciones: string) => ({
    id: "clasificador",
    nombre: "Clasificador",
    modelo: { conexionId: "openrouter", rol: "analyzer", nombreModelo: "vendor/modelo-prueba" },
    instrucciones,
    fuentes: [],
    herramientas: ["mcp.prueba_mcp.leer_estado", "interna.catalog_search"],
    salida: [{ tipo: "opciones", nombre: "intencion", requerido: true, opciones: ["compra", "soporte"] }],
    maxPasos: 2,
    timeoutLlamadaMs: 5000,
  });

  const flujo = {
    id: "atencion",
    nombre: "Atención",
    entrada: "clasificar",
    nodos: [{ id: "clasificar", agenteId: "clasificador", final: true }],
    aristas: [],
    presupuestoMs: 10000,
  };

  it("proveedores listar muestra la conexión guardada con el nombre de su secreto, sin claves", async () => {
    const r = await cli(["proveedores", "listar", "--json"], entorno);
    expect(codigoCon(r)).toBe(0);
    const [prov] = objetos(r);
    expect(prov).toMatchObject({ ok: true, tipo: "proveedor", id: "openrouter", secreto: "ai.openrouter.api_key" });
    expect(r.out + r.err).not.toContain(entorno.ENCRYPTION_MASTER_KEY as string);
  }, 60_000);

  it("registra la fuente MCP con referencias al entorno, la descubre y habilita solo la de lectura", async () => {
    const fuente = {
      name: FUENTE,
      kind: "mcp",
      config: { transporte: "http", url: mcp.url, cabeceras: [{ cabecera: "Authorization", desdeEntorno: "DOCS_TOKEN" }] },
    };
    const registro = await cli(["herramientas", "fuente-mcp-registrar", "--archivo", archivo("fuente.json", fuente)], entorno);
    expect(codigoCon(registro)).toBe(0);

    const descubrir = await cli(["herramientas", "descubrir", FUENTE, "--json"], entorno);
    expect(codigoCon(descubrir)).toBe(0);
    const herramientas = objetos(descubrir).filter((o) => o.tipo === "herramienta");
    expect(herramientas).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "mcp.prueba_mcp.leer_estado", soloLectura: true, habilitada: true }),
        expect.objectContaining({ id: "mcp.prueba_mcp.escribir_dato", soloLectura: false, habilitada: false }),
      ]),
    );
    expect(descubrir.out + descubrir.err).not.toContain(TOKEN_MCP);

    const escritura = await cli(["herramientas", "habilitar", "mcp.prueba_mcp.escribir_dato"], entorno);
    expect(escritura.codigo).toBe(3);
    expect(escritura.err).toContain("HERRAMIENTA_NO_SOLO_LECTURA");

    const lectura = await cli(["herramientas", "habilitar", "mcp.prueba_mcp.leer_estado"], entorno);
    expect(codigoCon(lectura)).toBe(0);
  }, 120_000);

  it("publica el agente; repetir la publicación no crea versión", async () => {
    const ruta = archivo("agente.json", agente("Clasifica el mensaje: {{entrada.texto}}"));
    const primera = await cli(["agentes", "publicar", "--archivo", ruta, "--json"], entorno);
    expect(codigoCon(primera)).toBe(0);
    expect(objetos(primera)[0]).toMatchObject({ tipo: "agente", slug: "clasificador", version: 1, creada: true });

    const segunda = await cli(["agentes", "publicar", "--archivo", ruta, "--json"], entorno);
    expect(objetos(segunda)[0]).toMatchObject({ version: 1, creada: false });
  }, 60_000);

  it("publica el flujo que referencia el agente", async () => {
    const r = await cli(["flujos", "publicar", "--archivo", archivo("flujo.json", flujo), "--json"], entorno);
    expect(codigoCon(r)).toBe(0);
    expect(objetos(r)[0]).toMatchObject({ tipo: "flujo", slug: "atencion", version: 1, creada: true });
  }, 60_000);

  it("un agente con una herramienta deshabilitada no se publica (HERRAMIENTA_INACTIVA, código 3)", async () => {
    const r = await cli(
      ["herramientas", "deshabilitar", "mcp.prueba_mcp.leer_estado", "--json"],
      entorno,
    );
    expect(codigoCon(r)).toBe(0);
    const v2 = await cli(
      ["agentes", "publicar", "--archivo", archivo("agente-inactivo.json", agente("Otra instrucción")), "--json"],
      entorno,
    );
    expect(v2.codigo).toBe(3);
    expect(JSON.parse(v2.out.split("\n")[0] as string)).toMatchObject({ codigo: "HERRAMIENTA_INACTIVA" });
    // Se vuelve a habilitar para el resto de pasos.
    await cli(["herramientas", "habilitar", "mcp.prueba_mcp.leer_estado"], entorno);
  }, 60_000);

  it("aplicar en dry-run muestra el plan y no escribe; con --ejecutar publica una versión nueva; repetirlo no crea nada", async () => {
    const documento = { agentes: [agente("Clasifica con más detalle: {{entrada.texto}}")], flujos: [flujo] };
    const ruta = archivo("doc.json", documento);

    const plan = await cli(["aplicar", ruta, "--json"], entorno);
    expect(codigoCon(plan)).toBe(0);
    expect(objetos(plan)).toEqual(
      expect.arrayContaining([expect.objectContaining({ tipo: "agente", id: "clasificador", accion: "nueva_version", version: 2 })]),
    );
    const sinEscribir = await cli(["agentes", "ver", "clasificador", "--json"], entorno);
    expect(objetos(sinEscribir)[0]).toMatchObject({ version: 1 });

    const ejecutar = await cli(["aplicar", ruta, "--ejecutar", "--json"], entorno);
    expect(codigoCon(ejecutar)).toBe(0);
    expect(objetos(ejecutar).at(-1)).toMatchObject({ tipo: "resumen", ejecutado: true, tieneErrores: false });
    expect(objetos(await cli(["agentes", "ver", "clasificador", "--json"], entorno))[0]).toMatchObject({ version: 2 });

    const repetir = await cli(["aplicar", ruta, "--ejecutar", "--json"], entorno);
    expect(codigoCon(repetir)).toBe(0);
    const acciones = objetos(repetir).filter((o) => o.tipo !== "resumen");
    expect(acciones.every((o) => o.accion === "sin_cambios")).toBe(true);
    expect(objetos(await cli(["agentes", "ver", "clasificador", "--json"], entorno))[0]).toMatchObject({ version: 2 });
  }, 120_000);

  it("un flujo con ciclo se rechaza con FLUJO_INVALIDO y código 3, y no se publica", async () => {
    const ciclo = {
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
    const r = await cli(["flujos", "publicar", "--archivo", archivo("ciclo.json", ciclo), "--json"], entorno);
    expect(r.codigo).toBe(3);
    const salida = JSON.parse(r.out.split("\n")[0] as string) as { codigo: string; problemas: unknown[] };
    expect(salida.codigo).toBe("FLUJO_INVALIDO");
    expect(salida.problemas.length).toBeGreaterThan(0);

    const lista = await cli(["flujos", "listar", "--json"], entorno);
    expect(objetos(lista).map((o) => o.slug)).toEqual(["atencion"]);
  }, 60_000);
});
