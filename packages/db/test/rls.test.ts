import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { type DbClient, setTenant, withTenant } from "../src/connection";
import { migrateDatabase } from "../src/migrate";
import { openDatabase } from "../src/connection";
import * as schema from "../src/schema";

/**
 * Aislamiento entre organizaciones con RLS (docs/02-datos.md, sección 11).
 * La conexión de prueba es superusuario (PGlite), que se salta RLS; por eso las
 * consultas de negocio van dentro de withTenant, que cambia a app_user.
 */
describe("E5: RLS y aislamiento entre organizaciones", () => {
  let client: DbClient;
  let orgA: string;
  let orgB: string;
  let contactA: string;
  let contactB: string;

  beforeEach(async () => {
    client = await openDatabase();
    await migrateDatabase(client.db);
    orgA = randomUUID();
    orgB = randomUUID();
    contactA = randomUUID();
    contactB = randomUUID();
    await client.db.insert(schema.organizations).values([
      { id: orgA, name: "Org A", timezone: "Europe/Madrid" },
      { id: orgB, name: "Org B", timezone: "Europe/Madrid" },
    ]);
    await client.db.insert(schema.contacts).values([
      { id: contactA, organizationId: orgA, displayName: "Contacto de A" },
      { id: contactB, organizationId: orgB, displayName: "Contacto de B" },
    ]);
  });

  afterEach(async () => {
    await client.close();
  });

  it("lectura: con contexto de A solo se ven filas de A", async () => {
    const rows = await withTenant(client.db, orgA, (tx) => tx.select().from(schema.contacts));
    expect(rows.map((r) => r.id)).toEqual([contactA]);
  });

  it("lectura: con contexto de A no se ven organizaciones ajenas", async () => {
    const rows = await withTenant(client.db, orgA, (tx) => tx.select().from(schema.organizations));
    expect(rows.map((r) => r.id)).toEqual([orgA]);
  });

  it("lectura por id: el contexto de A no encuentra el contacto de B", async () => {
    const rows = await withTenant(client.db, orgA, (tx) =>
      tx.select().from(schema.contacts).where(eq(schema.contacts.id, contactB)),
    );
    expect(rows).toHaveLength(0);
  });

  it("sin contexto de organización no se ve ninguna fila", async () => {
    const rows = await client.db.transaction(async (tx) => {
      await tx.execute(sql.raw("set local role app_user"));
      return tx.select().from(schema.contacts);
    });
    expect(rows).toHaveLength(0);
  });

  it("escritura: no se puede insertar con organization_id de otra organización", async () => {
    const error = await withTenant(client.db, orgA, (tx) =>
      tx.insert(schema.contacts).values({ organizationId: orgB, displayName: "Intruso" }),
    ).then(
      () => null,
      (e: Error & { cause?: Error }) => e,
    );
    // Drizzle envuelve el error del driver: el motivo está en la causa.
    expect(error?.cause?.message ?? error?.message).toMatch(/row-level security/i);
    const count = await client.db.select().from(schema.contacts);
    expect(count).toHaveLength(2);
  });

  it("escritura: no se puede modificar una fila de otra organización", async () => {
    const updated = await withTenant(client.db, orgA, (tx) =>
      tx
        .update(schema.contacts)
        .set({ displayName: "Hackeado" })
        .where(eq(schema.contacts.id, contactB))
        .returning({ id: schema.contacts.id }),
    );
    expect(updated).toHaveLength(0);
    const [row] = await client.db.select().from(schema.contacts).where(eq(schema.contacts.id, contactB));
    expect(row?.displayName).toBe("Contacto de B");
  });

  it("escritura: no se puede borrar una fila de otra organización", async () => {
    const deleted = await withTenant(client.db, orgA, (tx) =>
      tx.delete(schema.contacts).where(eq(schema.contacts.id, contactB)).returning({ id: schema.contacts.id }),
    );
    expect(deleted).toHaveLength(0);
    expect(await client.db.select().from(schema.contacts)).toHaveLength(2);
  });

  it("escritura válida: con contexto de A se inserta en A", async () => {
    await withTenant(client.db, orgA, (tx) =>
      tx.insert(schema.contacts).values({ organizationId: orgA, displayName: "Nuevo de A" }),
    );
    const rows = await withTenant(client.db, orgA, (tx) => tx.select().from(schema.contacts));
    expect(rows.map((r) => r.displayName).sort()).toEqual(["Contacto de A", "Nuevo de A"]);
  });

  it("el contexto no se filtra a la siguiente transacción", async () => {
    await withTenant(client.db, orgA, async (tx) => {
      await setTenant(tx, orgA);
    });
    const rows = await client.db.transaction(async (tx) => {
      await tx.execute(sql.raw("set local role app_user"));
      return tx.select().from(schema.contacts);
    });
    expect(rows).toHaveLength(0);
  });

  it("la conexión de servicio sigue viendo todas las organizaciones (uso solo de sistema)", async () => {
    const rows = await client.db.select().from(schema.contacts);
    expect(rows).toHaveLength(2);
  });
});
