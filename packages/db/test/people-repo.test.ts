import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { openDatabase, type Db, type DbClient } from "../src/connection";
import { migrateDatabase } from "../src/migrate";
import * as schema from "../src/schema";
import { PeopleRepository, mustChangePasswordFor } from "../src/people-repo";

/*
 * D-02: alta de operadores con contraseña temporal, restablecimiento y cambio obligatorio.
 * Sobre PGlite con todas las migraciones aplicadas desde cero (incluida 0010).
 */

describe("personas: operadores y contraseña temporal", () => {
  let client: DbClient;
  let repo: PeopleRepository;
  let orgId: string;
  let ownerMembershipId: string;

  beforeEach(async () => {
    client = await openDatabase();
    await migrateDatabase(client);
    const [org] = await client.db
      .insert(schema.organizations)
      .values({ name: "Agencia de prueba", timezone: "Europe/Madrid" })
      .returning({ id: schema.organizations.id });
    orgId = org!.id;
    const ownerUserId = randomUUID();
    await client.db.insert(schema.user).values({ id: ownerUserId, name: "Propietaria", email: "owner@example.com" });
    ownerMembershipId = randomUUID();
    await client.db
      .insert(schema.memberships)
      .values({ id: ownerMembershipId, organizationId: orgId, userId: ownerUserId, role: "owner", status: "active" });
    repo = new PeopleRepository(client.db as unknown as Db);
  });

  afterEach(async () => {
    await client.close();
  });

  it("la columna nueva existe y es false por defecto", async () => {
    const id = randomUUID();
    await client.db.insert(schema.user).values({ id, name: "Persona", email: "defecto@example.com" });
    const [row] = await client.db.select().from(schema.user).where(eq(schema.user.id, id));
    expect(row?.mustChangePassword).toBe(false);
  });

  it("crea un operador con marca pendiente, rol agent y credencial; el listado lo muestra", async () => {
    const created = await repo.createOperator({
      organizationId: orgId,
      name: "Operadora",
      email: "operadora@example.com",
      passwordHash: "hash-temporal",
      actorMembershipId: ownerMembershipId,
    });
    expect(created).not.toBeNull();
    const members = await repo.listMembers(orgId);
    const operator = members.find((m) => m.membershipId === created?.membershipId);
    expect(operator).toMatchObject({ role: "agent", status: "active", mustChangePassword: true, email: "operadora@example.com" });
    expect(await repo.credentialOf(created!.userId)).toEqual({ passwordHash: "hash-temporal", mustChangePassword: true });
    expect(await mustChangePasswordFor(client.db as unknown as Db, created!.userId)).toBe(true);
  });

  it("no crea dos usuarios con el mismo correo", async () => {
    const input = { organizationId: orgId, name: "Una", email: "repetido@example.com", passwordHash: "h", actorMembershipId: ownerMembershipId };
    expect(await repo.createOperator(input)).not.toBeNull();
    expect(await repo.createOperator({ ...input, name: "Otra" })).toBeNull();
  });

  it("restablecer sustituye la credencial, vuelve a marcar el cambio y cierra sesiones", async () => {
    const created = await repo.createOperator({
      organizationId: orgId,
      name: "Operadora",
      email: "sesiones@example.com",
      passwordHash: "primera",
      actorMembershipId: ownerMembershipId,
    });
    const userId = created!.userId;
    await repo.completePasswordChange(userId, "elegida-por-ella");
    await client.db.insert(schema.session).values({
      id: randomUUID(),
      token: `token-${randomUUID()}`,
      userId,
      expiresAt: new Date(Date.now() + 60_000),
    });

    await repo.resetPassword({
      organizationId: orgId,
      membershipId: created!.membershipId,
      userId,
      passwordHash: "segunda",
      actorMembershipId: ownerMembershipId,
    });

    expect(await repo.credentialOf(userId)).toEqual({ passwordHash: "segunda", mustChangePassword: true });
    const sessions = await client.db.select().from(schema.session).where(eq(schema.session.userId, userId));
    expect(sessions).toHaveLength(0);
  });

  it("completar el cambio sustituye la credencial y borra la marca", async () => {
    const created = await repo.createOperator({
      organizationId: orgId,
      name: "Operadora",
      email: "cambio@example.com",
      passwordHash: "temporal",
      actorMembershipId: ownerMembershipId,
    });
    await repo.completePasswordChange(created!.userId, "definitiva");
    expect(await repo.credentialOf(created!.userId)).toEqual({ passwordHash: "definitiva", mustChangePassword: false });
    expect(await mustChangePasswordFor(client.db as unknown as Db, created!.userId)).toBe(false);
  });

  it("findMember no devuelve membresías de otra organización", async () => {
    const [other] = await client.db
      .insert(schema.organizations)
      .values({ name: "Otra", timezone: "UTC" })
      .returning({ id: schema.organizations.id });
    expect(await repo.findMember(other!.id, ownerMembershipId)).toBeNull();
    expect(await repo.findMember(orgId, ownerMembershipId)).toMatchObject({ role: "owner" });
  });
});
