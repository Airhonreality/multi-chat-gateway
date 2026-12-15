import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it } from "vitest";
import { cambiarHabilitacionHerramienta, descubrirHerramientas } from "../../../packages/core/src/agents-admin/fuentes";
import { registrarFuenteBaseDatos } from "../../../packages/core/src/agents-admin/fuentes-bd";
import { createToolRegistry } from "../../../packages/core/src/ai/tool-registry";
import type { ContextoTurnoFlujo } from "../../../packages/core/src/flows/turno";
import type { SecretsPort } from "../../../packages/core/src/ports";
import * as schema from "../../../packages/db/src/schema";
import { ToolSourceRepository } from "../../../packages/db/src/agents-repo";
import { crearPuertoBaseDatos } from "../../../packages/db/src/base-datos-fuente";
import { conexionPrueba, createPgTestDatabase, describePg, PG_URL, type PgTestDatabase } from "../../../packages/db/test/pg-helpers";
import { herramientasDeFuentes } from "../../../apps/web/src/lib/ai/flujos";

/*
 * Herramientas base_datos del turno de un flujo contra Postgres real: registro, descubrimiento,
 * habilitación y ejecución por el mismo camino que usa `flujos probar`. Base temporal propia, esquema
 * temporal, tabla con organization_id y un rol de solo lectura. Al terminar se borra todo.
 */

const ORG_A = randomUUID();
const ORG_B = randomUUID();
const SUFIJO = randomUUID().replace(/-/g, "").slice(0, 8);
const ESQUEMA = `prueba_bd_${SUFIJO}`;
const ROL = `prueba_bd_lector_${SUFIJO}`;
const CLAVE = `clave-prueba-${SUFIJO}`;
const FUENTE = `catalogo_${SUFIJO}`.slice(0, 32);
const ID = `base_datos.productos.buscar`;

describePg("herramientas base_datos del turno contra Postgres real", () => {
  let pgt: PgTestDatabase;
  let admin: ReturnType<typeof conexionPrueba>;
  let secretos: SecretsPort;
  let repo: ToolSourceRepository;

  beforeAll(async () => {
    pgt = await createPgTestDatabase();
    admin = conexionPrueba(PG_URL!);
    const dueno = conexionPrueba(pgt.url);
    await dueno.unsafe(`create schema "${ESQUEMA}"`);
    await dueno.unsafe(`
      create table "${ESQUEMA}".productos (
        id integer primary key,
        organization_id uuid not null,
        sku text not null,
        nombre text not null,
        categoria text
      );
    `);
    await dueno.unsafe(
      `insert into "${ESQUEMA}".productos values
        (1, $1, 'LMP-01', 'Lámpara Solar Nómada', 'iluminacion'),
        (2, $1, 'MES-02', 'Mesa de roble plegable', 'mobiliario'),
        (3, $2, 'LMP-99', 'Lámpara Solar Nómada', 'iluminacion')`,
      [ORG_A, ORG_B],
    );
    await admin.unsafe(`create role "${ROL}" login password '${CLAVE}'`);
    await dueno.unsafe(`grant usage on schema "${ESQUEMA}" to "${ROL}"; grant select on "${ESQUEMA}".productos to "${ROL}";`);
    await dueno.end();

    const url = new URL(pgt.url);
    url.username = ROL;
    url.password = CLAVE;
    const urls: Record<string, string> = { bd_productos_lector: url.toString() };
    secretos = {
      get: async ({ name }) => {
        const valor = urls[name];
        if (!valor) throw new Error(`Secreto no configurado: ${name}`);
        return valor;
      },
    };
    repo = new ToolSourceRepository(pgt.client.db);
    await pgt.client.db.insert(schema.organizations).values([
      { id: ORG_A, name: "Org A prueba", timezone: "Europe/Madrid" },
      { id: ORG_B, name: "Org B prueba", timezone: "Europe/Madrid" },
    ]);
  });

  afterAll(async () => {
    await pgt?.dispose();
    await admin?.unsafe(`drop role if exists "${ROL}"`).catch(() => undefined);
    await admin?.end({ timeout: 5 });
  });

  it("registra, descubre y habilita la fuente; el turno ejecuta la búsqueda con la organización del servidor", async () => {
    const bd = crearPuertoBaseDatos(secretos);
    await registrarFuenteBaseDatos(
      ORG_A,
      {
        name: FUENTE,
        kind: "base_datos",
        secreto: "bd_productos_lector",
        esquema: ESQUEMA,
        limiteFilas: 10,
        tablas: [{ nombre: "productos", tieneOrganizationId: true, columnas: ["sku", "nombre", "categoria"], filtros: [{ columna: "nombre", operadores: ["contiene"] }] }],
      },
      { tools: repo, bd },
    );
    const descubierto = await descubrirHerramientas(ORG_A, FUENTE, {
      tools: repo,
      discovery: { descubrir: async () => { throw new Error("sin MCP en esta prueba"); } },
      bd,
    });
    expect(descubierto.herramientas.map((h) => h.id)).toEqual([ID]);
    await cambiarHabilitacionHerramienta(ORG_A, FUENTE, ID, true, { tools: repo });

    const fuentes = await repo.list(ORG_A);
    const turno = await herramientasDeFuentes({ entorno: {}, secretos }, ORG_A, fuentes);
    try {
      expect(turno.omitidas).toEqual([]);
      const registro = createToolRegistry<ContextoTurnoFlujo, unknown>(turno.proveedores, {
        timers: { start: () => ({ elapsed: new Promise<void>(() => undefined), cancel: () => undefined }) },
      });
      const contexto = { organizationId: ORG_A } as ContextoTurnoFlujo;

      const existente = await registro.call(ID, { nombre__contiene: "lámpara" }, contexto);
      expect(existente).toMatchObject({ ok: true });
      if (!existente.ok) throw new Error("debía responder");
      const filas = (existente.value as { filas: Array<{ sku: string }> }).filas;
      // Solo la organización del servidor: LMP-99 (de ORG_B) no aparece.
      expect(filas.map((f) => f.sku)).toEqual(["LMP-01"]);

      const inexistente = await registro.call(ID, { nombre__contiene: "teletransportador" }, contexto);
      expect(inexistente).toMatchObject({ ok: true, value: { filas: [] } });

      // El modelo no puede enviar la organización: el esquema no admite propiedades extra.
      const intento = await registro.call(ID, { nombre__contiene: "lámpara", organization_id: ORG_B }, contexto);
      expect(intento).toEqual({ ok: false, code: "INVALID_ARGUMENTS", message: `Argumentos no válidos para ${ID}` });
    } finally {
      await turno.liberar();
    }
  });

  it("sin secreto disponible el turno sigue sin la herramienta y el motivo no contiene datos de conexión", async () => {
    const fuentes = await repo.list(ORG_A);
    const sinSecreto: SecretsPort = { get: async () => { throw new Error("postgres://x:y@h/d"); } };
    const turno = await herramientasDeFuentes({ entorno: {}, secretos: sinSecreto }, ORG_A, fuentes);
    expect(turno.proveedores.map((p) => p.origen)).toEqual(["interna"]);
    expect(turno.omitidas).toEqual([{ origen: `base_datos.${FUENTE}`, motivo: `No está disponible el secreto de conexión bd_productos_lector` }]);
    expect(JSON.stringify(turno.omitidas)).not.toContain("postgres://");
  });
});
