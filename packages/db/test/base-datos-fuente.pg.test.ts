import { randomUUID } from "node:crypto";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  ConfigBaseDatos,
  createToolRegistry,
  descubrirHerramientas,
  registrarFuenteBaseDatos,
  type SecretsPort,
} from "@agency/core";
import { systemTimers } from "../../core/src/ai/timeout";
import * as schema from "../src/schema";
import { ToolSourceRepository } from "../src/agents-repo";
import { abrirProveedorBaseDatos, crearEjecutorBaseDatos, crearPuertoBaseDatos } from "../src/base-datos-fuente";
import { createPgTestDatabase, describePg, PG_URL, type PgTestDatabase } from "./pg-helpers";

/*
 * Fuentes base_datos contra Postgres real (docs/decisions/e14-agentes-mcp.md, secciones 5 y 6).
 * Base temporal propia del fichero; dentro, un esquema temporal con tablas, una vista lenta y roles
 * de prueba (lector, escritor, superusuario, BYPASSRLS). Al terminar se borra todo: la base, y los
 * roles (que son globales del servidor). Sin red externa.
 */

const ORG_A = randomUUID();
const ORG_B = randomUUID();
const SUFIJO = randomUUID().replace(/-/g, "").slice(0, 8);
const ESQUEMA = `bd_prueba_${SUFIJO}`;
const ROL_LECTOR = `bd_lector_${SUFIJO}`;
const ROL_ESCRITOR = `bd_escritor_${SUFIJO}`;
const ROL_SUPER = `bd_super_${SUFIJO}`;
const ROL_RLS = `bd_rls_${SUFIJO}`;
const CLAVE = `clave-prueba-${SUFIJO}`;

const CONFIG_BASE = {
  esquema: ESQUEMA,
  limiteFilas: 5,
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

const CONFIG = ConfigBaseDatos.parse(CONFIG_BASE);

describePg("fuentes base_datos contra Postgres real", () => {
  let pgt: PgTestDatabase;
  let admin: ReturnType<typeof postgres>;
  let superUrl: string;
  let urls: Record<string, string>;
  let secretos: SecretsPort;
  let repo: ToolSourceRepository;
  let db: PgTestDatabase["client"]["db"];

  const sqlDe = (ruta: string) => postgres(ruta, { max: 1, prepare: false, onnotice: () => undefined });

  beforeAll(async () => {
    pgt = await createPgTestDatabase();
    db = pgt.client.db;
    superUrl = pgt.url;
    admin = postgres(PG_URL!, { max: 1, prepare: false, onnotice: () => undefined });
    const dueno = sqlDe(superUrl);

    await dueno.unsafe(`create schema "${ESQUEMA}"`);
    await dueno.unsafe(`
      create table "${ESQUEMA}".pedidos (
        id integer primary key,
        organization_id uuid not null,
        estado text,
        total numeric,
        creado_en timestamptz not null,
        secreto_interno text
      );
      create table "${ESQUEMA}".catalogo (codigo text primary key, nombre text);
      create view "${ESQUEMA}".lenta as select 'x'::text as codigo, (select pg_sleep(1.5))::text as espera;
    `);
    const filas: Array<[number, string, string, number, string]> = [
      [1, ORG_A, "pagado", 10, "2026-01-01T00:00:00Z"],
      [2, ORG_A, "pagado", 20, "2026-02-01T00:00:00Z"],
      [3, ORG_A, "pagado", 30, "2026-03-01T00:00:00Z"],
      [4, ORG_A, "x' OR '1'='1", 40, "2026-04-01T00:00:00Z"],
      [5, ORG_A, "pendiente", 50, "2026-05-01T00:00:00Z"],
      [6, ORG_A, "pendiente", 60, "2026-06-01T00:00:00Z"],
      [7, ORG_B, "pagado", 70, "2026-01-15T00:00:00Z"],
      [8, ORG_B, "pagado", 80, "2026-02-15T00:00:00Z"],
    ];
    for (const [id, org, estado, total, fecha] of filas) {
      await dueno.unsafe(
        `insert into "${ESQUEMA}".pedidos (id, organization_id, estado, total, creado_en, secreto_interno) values ($1, $2, $3, $4, $5, 'interno')`,
        [id, org, estado, total, fecha],
      );
    }
    await dueno.unsafe(`insert into "${ESQUEMA}".catalogo values ('A1', 'Alfa'), ('B2', 'Beta'), ('C3', 'Gamma')`);

    // Roles de prueba (globales del servidor: se borran en afterAll).
    await admin.unsafe(`create role "${ROL_LECTOR}" login password '${CLAVE}'`);
    await admin.unsafe(`create role "${ROL_ESCRITOR}" login password '${CLAVE}'`);
    await admin.unsafe(`create role "${ROL_SUPER}" login superuser password '${CLAVE}'`);
    await admin.unsafe(`create role "${ROL_RLS}" login bypassrls password '${CLAVE}'`);
    await dueno.unsafe(`
      grant usage on schema "${ESQUEMA}" to "${ROL_LECTOR}", "${ROL_ESCRITOR}", "${ROL_RLS}";
      grant select on all tables in schema "${ESQUEMA}" to "${ROL_LECTOR}", "${ROL_ESCRITOR}", "${ROL_RLS}";
      grant select on "${ESQUEMA}".lenta to "${ROL_LECTOR}";
      grant insert on "${ESQUEMA}".pedidos to "${ROL_ESCRITOR}";
    `);
    await dueno.end();

    urls = {
      bd_lector: urlCon(ROL_LECTOR),
      bd_escritor: urlCon(ROL_ESCRITOR),
      bd_super: urlCon(ROL_SUPER),
      bd_rls: urlCon(ROL_RLS),
    };
    secretos = {
      get: async ({ name }) => {
        const url = urls[name];
        if (!url) throw new Error("secreto no encontrado");
        return url;
      },
    };
    repo = new ToolSourceRepository(db);
    await db.insert(schema.organizations).values([
      { id: ORG_A, name: "Org A prueba", timezone: "Europe/Madrid" },
      { id: ORG_B, name: "Org B prueba", timezone: "Europe/Madrid" },
    ]);
  });

  afterAll(async () => {
    await pgt?.dispose();
    for (const rol of [ROL_LECTOR, ROL_ESCRITOR, ROL_SUPER, ROL_RLS]) {
      await admin.unsafe(`drop role if exists "${rol}"`).catch(() => undefined);
    }
    await admin.end({ timeout: 5 });
  });

  function urlCon(usuario: string): string {
    const u = new URL(superUrl);
    u.username = usuario;
    u.password = CLAVE;
    return u.toString();
  }

  async function nuevaOrganizacion(): Promise<string> {
    const id = randomUUID();
    await db.insert(schema.organizations).values({ id, name: `Org ${id.slice(0, 6)}`, timezone: "Europe/Madrid" });
    return id;
  }

  const archivo = (secreto: string, cambios: Partial<typeof CONFIG_BASE> = {}) => ({
    name: "bd_crm",
    kind: "base_datos",
    secreto,
    ...CONFIG_BASE,
    ...cambios,
  });

  const noDescubre = { descubrir: async () => Promise.reject(new Error("no debe usarse para base_datos")) };

  it("la introspección lee el catálogo: tipos, permisos y ausencia de escritura para el lector", async () => {
    const insp = await crearPuertoBaseDatos(secretos).inspeccionar({
      organizationId: ORG_A,
      secreto: "bd_lector",
      esquema: ESQUEMA,
      tablas: ["pedidos", "catalogo", "noexiste"],
    });
    expect(insp.superusuario).toBe(false);
    expect(insp.bypassRls).toBe(false);
    expect(insp.escritura).toEqual([]);
    const pedidos = insp.tablas.find((t) => t.nombre === "pedidos")!;
    expect(pedidos.existe).toBe(true);
    expect(pedidos.columnas.find((c) => c.nombre === "total")).toMatchObject({ tipo: "numero", legible: true });
    expect(pedidos.columnas.find((c) => c.nombre === "id")?.tipo).toBe("entero");
    expect(pedidos.columnas.find((c) => c.nombre === "creado_en")?.tipo).toBe("fecha");
    expect(insp.tablas.find((t) => t.nombre === "noexiste")?.existe).toBe(false);
  });

  it("rechaza el registro si el usuario puede escribir, y no guarda nada", async () => {
    const org = await nuevaOrganizacion();
    const error = await registrarFuenteBaseDatos(org, archivo("bd_escritor"), {
      tools: repo,
      bd: crearPuertoBaseDatos(secretos),
    }).catch((e: unknown) => e as { codigo?: string; detalles?: Array<{ mensaje: string }> });
    expect(error.codigo).toBe("FUENTE_BD_NO_SOLO_LECTURA");
    expect(JSON.stringify(error.detalles)).toMatch(/pedidos:INSERT/);
    expect(await repo.getSource(org, "bd_crm")).toBeNull();
  });

  it("rechaza el registro con superusuario o con BYPASSRLS", async () => {
    for (const secreto of ["bd_super", "bd_rls"]) {
      const org = await nuevaOrganizacion();
      await expect(
        registrarFuenteBaseDatos(org, archivo(secreto), { tools: repo, bd: crearPuertoBaseDatos(secretos) }),
      ).rejects.toMatchObject({ codigo: "FUENTE_BD_NO_SOLO_LECTURA" });
    }
  });

  it("rechaza una lista blanca que no coincide con la base (organización o columna)", async () => {
    const org = await nuevaOrganizacion();
    const sinOrg = structuredClone(CONFIG_BASE);
    sinOrg.tablas[0]!.tieneOrganizationId = false;
    await expect(
      registrarFuenteBaseDatos(org, archivo("bd_lector", { tablas: sinOrg.tablas }), { tools: repo, bd: crearPuertoBaseDatos(secretos) }),
    ).rejects.toMatchObject({ codigo: "FUENTE_INVALIDA" });
    const columnaFalsa = structuredClone(CONFIG_BASE);
    columnaFalsa.tablas[1]!.columnas.push("no_existe");
    await expect(
      registrarFuenteBaseDatos(org, archivo("bd_lector", { tablas: columnaFalsa.tablas }), { tools: repo, bd: crearPuertoBaseDatos(secretos) }),
    ).rejects.toMatchObject({ codigo: "FUENTE_INVALIDA" });
    expect(await repo.getSource(org, "bd_crm")).toBeNull();
  });

  describe("con una fuente registrada de solo lectura", () => {
    let org: string;
    let proveedorAbierto: Awaited<ReturnType<typeof abrirProveedorBaseDatos>>;
    let registro: ReturnType<typeof createToolRegistry>;

    beforeAll(async () => {
      // ORG_A es la organización de las filas de prueba.
      org = ORG_A;
      const puerto = crearPuertoBaseDatos(secretos);
      const creada = await registrarFuenteBaseDatos(org, archivo("bd_lector"), { tools: repo, bd: puerto });
      expect(creada).toEqual({ fuente: "bd_crm", creada: true, herramientas: 0 });
      const descubierta = await descubrirHerramientas(org, "bd_crm", { tools: repo, discovery: noDescubre, bd: puerto });
      expect(descubierta.herramientas.map((h) => h.id)).toEqual(["base_datos.pedidos.buscar", "base_datos.catalogo.buscar"]);
      const guardada = await repo.getSource(org, "bd_crm");
      expect(guardada?.tools.map((t) => t.toolId).sort()).toEqual(["base_datos.catalogo.buscar", "base_datos.pedidos.buscar"]);
      expect(guardada?.source.secretRefs).toEqual([{ campo: "conexion", secreto: "bd_lector" }]);
      expect(JSON.stringify(guardada?.source.config)).not.toContain(CLAVE);

      proveedorAbierto = await abrirProveedorBaseDatos({ organizationId: org, secreto: "bd_lector", config: CONFIG, secretos });
      registro = createToolRegistry([proveedorAbierto.proveedor], { timers: systemTimers });
    });

    afterAll(async () => {
      await proveedorAbierto?.cerrar();
    });

    const buscar = (args: Record<string, unknown>) => registro.call("base_datos.pedidos.buscar", args, { organizationId: org });

    const idsDe = (salida: Awaited<ReturnType<typeof buscar>>): number[] => {
      if (!salida.ok) throw new Error(`falló: ${salida.code} ${salida.message}`);
      return (salida.value as { filas: Array<{ id: number }> }).filas.map((f) => f.id).sort((a, b) => a - b);
    };

    it("filtra por igualdad y solo devuelve filas de la organización del servidor", async () => {
      expect(idsDe(await buscar({ estado: "pagado" }))).toEqual([1, 2, 3]);
    });

    it("con el contexto de otra organización ve solo sus filas", async () => {
      const otra = await nuevaOrganizacion();
      const salida = await registro.call("base_datos.pedidos.buscar", { estado: "pagado" }, { organizationId: otra });
      expect(salida.ok && (salida.value as { filas: unknown[] }).filas).toEqual([]);
      const orgB = await registro.call("base_datos.pedidos.buscar", { estado: "pagado" }, { organizationId: ORG_B });
      expect(idsDe(orgB)).toEqual([7, 8]);
    });

    it("trata valores maliciosos como datos, no como SQL", async () => {
      // Igualdad con el texto literal: coincide exactamente con la fila 4.
      expect(idsDe(await buscar({ estado: "x' OR '1'='1" }))).toEqual([4]);
      // Contiene con comillas: también es un literal.
      expect(idsDe(await buscar({ estado__contiene: "' OR" }))).toEqual([4]);
      // Estos no deben devolver nada (y no deben ejecutar nada).
      for (const malicioso of ["OR 1=1", "x' OR 1=1 --", "\" or \"\"=\""]) {
        expect(idsDe(await buscar({ estado: malicioso }))).toEqual([]);
      }
      const sentencia = await buscar({ estado: "'; drop table \"" + ESQUEMA + "\".pedidos; --" });
      expect(idsDe(sentencia)).toEqual([]);
      const [{ n }] = await sqlDe(superUrl).unsafe<Array<{ n: number }>>(`select count(*)::int as n from "${ESQUEMA}".pedidos`);
      expect(n).toBe(8);
    });

    it("filtros de rango sobre números y fechas", async () => {
      expect(idsDe(await buscar({ total__desde: 25, total__hasta: 55 }))).toEqual([3, 4, 5]);
      expect(idsDe(await buscar({ creado_en__desde: "2026-03-01T00:00:00Z" }))).toEqual([3, 4, 5, 6]);
    });

    it("rechaza columnas fuera del esquema y organizationId enviado por el modelo", async () => {
      const porColumna = await buscar({ secreto_interno: "interno" });
      const porOrg = await buscar({ organizationId: ORG_B });
      expect(porColumna).toMatchObject({ ok: false, code: "INVALID_ARGUMENTS" });
      expect(porOrg).toMatchObject({ ok: false, code: "INVALID_ARGUMENTS" });
    });

    it("respeta el límite de filas: por encima del máximo se rechaza y sin límite se aplica el máximo", async () => {
      const excesivo = await registro.call("base_datos.pedidos.buscar", { limite: 1000 }, { organizationId: org });
      expect(excesivo).toMatchObject({ ok: false, code: "INVALID_ARGUMENTS" });
      const pedido = await registro.call("base_datos.pedidos.buscar", { limite: 2 }, { organizationId: org });
      expect(pedido.ok && (pedido.value as { filas: unknown[] }).filas.length).toBe(2);
      const sinLimite = await registro.call("base_datos.pedidos.buscar", {}, { organizationId: org });
      expect(sinLimite.ok && (sinLimite.value as { filas: unknown[] }).filas.length).toBe(5);
    });

    it("una tabla sin organization_id no se filtra por organización y se marca así en la lista blanca", async () => {
      const salida = await registro.call("base_datos.catalogo.buscar", {}, { organizationId: org });
      expect(salida.ok && (salida.value as { filas: unknown[] }).filas.length).toBe(3);
      expect(salida.ok && salida.meta.untrusted).toBe(true);
    });
  });

  it("el tiempo máximo corta la consulta en la base y en el registro", async () => {
    const org = await nuevaOrganizacion();
    const lenta = ConfigBaseDatos.parse({
      esquema: ESQUEMA,
      tiempoMaxMs: 300,
      tablas: [{ nombre: "lenta", tieneOrganizationId: false, columnas: ["codigo", "espera"], filtros: [] }],
    });
    // La vista `lenta` no está en la lista blanca de la fuente de arriba: se registra aparte.
    const ejecutor = crearEjecutorBaseDatos(urls.bd_lector!);
    try {
      const inicio = Date.now();
      await expect(ejecutor.ejecutar({ sql: `select pg_sleep(1.5)`, valores: [], tiempoMaxMs: 200 })).rejects.toThrow();
      expect(Date.now() - inicio).toBeLessThan(1200);
    } finally {
      await ejecutor.cerrar();
    }

    const abierto = await abrirProveedorBaseDatos({ organizationId: org, secreto: "bd_lector", config: lenta, secretos });
    try {
      const registro = createToolRegistry([abierto.proveedor], { timers: systemTimers });
      const inicio = Date.now();
      const salida = await registro.call("base_datos.lenta.buscar", {}, { organizationId: org });
      expect(salida.ok).toBe(false);
      expect(Date.now() - inicio).toBeLessThan(1200);
    } finally {
      await abierto.cerrar();
    }
  });

  it("la ejecución va en transacción de solo lectura aunque el usuario tenga permiso de escritura", async () => {
    const ejecutor = crearEjecutorBaseDatos(urls.bd_escritor!);
    try {
      await expect(
        ejecutor.ejecutar({
          sql: `insert into "${ESQUEMA}".pedidos (id, organization_id, estado, total, creado_en) values (99, $1, 'x', 1, now())`,
          valores: [ORG_A],
          tiempoMaxMs: 1000,
        }),
      ).rejects.toThrow(/read-only/i);
    } finally {
      await ejecutor.cerrar();
    }
    const [{ n }] = await sqlDe(superUrl).unsafe<Array<{ n: number }>>(`select count(*)::int as n from "${ESQUEMA}".pedidos where id = 99`);
    expect(n).toBe(0);
  });
});
