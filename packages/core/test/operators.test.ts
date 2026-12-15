import { describe, expect, it } from "vitest";
import {
  changeTemporaryPassword,
  inviteOperator,
  resetOperatorPassword,
  type PeopleDirectory,
  type PersonRecord,
} from "../src";
import { MEMBERSHIP, ORG } from "./fakes";

const OWNER_MEMBERSHIP = MEMBERSHIP;
const OPERATOR_MEMBERSHIP = "55555555-5555-4555-8555-555555555555";
const OPERATOR_USER = "66666666-6666-4666-8666-666666666666";
const OWNER_USER = "77777777-7777-4777-8777-777777777777";

/** Repositorio en memoria: guarda hashes y marcas tal como lo haría la base. */
function memoryDirectory(seed: PersonRecord[] = []) {
  const people = new Map<string, PersonRecord>(seed.map((p) => [p.membershipId, { ...p }]));
  const credentials = new Map<string, { passwordHash: string | null; mustChangePassword: boolean }>();
  for (const p of seed) credentials.set(p.userId, { passwordHash: `hash:${p.userId}`, mustChangePassword: p.mustChangePassword });
  const revokedSessions: string[] = [];
  const directory: PeopleDirectory = {
    async listMembers(organizationId) {
      return organizationId === ORG ? [...people.values()] : [];
    },
    async findMember(organizationId, membershipId) {
      const p = people.get(membershipId);
      return p && organizationId === ORG ? { ...p } : null;
    },
    async createOperator(input) {
      if ([...people.values()].some((p) => p.email === input.email)) return null;
      const userId = `user-${people.size + 1}`;
      const membershipId = `membership-${people.size + 1}`;
      people.set(membershipId, {
        membershipId,
        userId,
        name: input.name,
        email: input.email,
        role: "agent",
        status: "active",
        mustChangePassword: true,
      });
      credentials.set(userId, { passwordHash: input.passwordHash, mustChangePassword: true });
      return { userId, membershipId };
    },
    async resetPassword(input) {
      credentials.set(input.userId, { passwordHash: input.passwordHash, mustChangePassword: true });
      revokedSessions.push(input.userId);
      const p = people.get(input.membershipId);
      if (p) people.set(input.membershipId, { ...p, mustChangePassword: true });
    },
    async credentialOf(userId) {
      const c = credentials.get(userId);
      return c ? { ...c } : null;
    },
    async completePasswordChange(userId, passwordHash) {
      credentials.set(userId, { passwordHash, mustChangePassword: false });
      for (const [membershipId, p] of people) {
        if (p.userId === userId) people.set(membershipId, { ...p, mustChangePassword: false });
      }
    },
  };
  return { directory, people, credentials, revokedSessions };
}

const OPERATOR: PersonRecord = {
  membershipId: OPERATOR_MEMBERSHIP,
  userId: OPERATOR_USER,
  name: "Lucía Operadora",
  email: "lucia@example.com",
  role: "agent",
  status: "active",
  mustChangePassword: false,
};

const OWNER: PersonRecord = {
  membershipId: OWNER_MEMBERSHIP,
  userId: OWNER_USER,
  name: "Propietaria",
  email: "dueña@example.com",
  role: "owner",
  status: "active",
  mustChangePassword: false,
};

const TEMP = "Temporal-1234567";
const hashPassword = async (p: string) => `hash:${p}`;
const verifyPassword = async ({ hash, password }: { hash: string; password: string }) => hash === `hash:${password}`;

describe("invitar operador", () => {
  it("crea usuario con marca pendiente y membresía operador, y devuelve la temporal una vez", async () => {
    const { directory, credentials } = memoryDirectory([OWNER]);
    const result = await inviteOperator(
      { organizationId: ORG, actorMembershipId: OWNER_MEMBERSHIP, name: "  Nuevo Operador ", email: "Nuevo@Example.com" },
      { directory, hashPassword, generateTemporaryPassword: () => TEMP },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.temporaryPassword).toBe(TEMP);
    expect(result.value.email).toBe("nuevo@example.com");
    expect(result.value.name).toBe("Nuevo Operador");
    const cred = credentials.get(result.value.userId);
    expect(cred).toEqual({ passwordHash: `hash:${TEMP}`, mustChangePassword: true });
  });

  it("rechaza un correo que ya existe", async () => {
    const { directory } = memoryDirectory([OWNER, OPERATOR]);
    const result = await inviteOperator(
      { organizationId: ORG, actorMembershipId: OWNER_MEMBERSHIP, name: "Otra", email: "LUCIA@example.com" },
      { directory, hashPassword, generateTemporaryPassword: () => TEMP },
    );
    expect(result).toMatchObject({ ok: false, error: { code: "EMAIL_TAKEN" } });
  });

  it("valida nombre y correo sin tocar el repositorio", async () => {
    const { directory, people } = memoryDirectory([OWNER]);
    const result = await inviteOperator(
      { organizationId: ORG, actorMembershipId: OWNER_MEMBERSHIP, name: "A", email: "no-es-correo" },
      { directory, hashPassword, generateTemporaryPassword: () => TEMP },
    );
    expect(result).toMatchObject({ ok: false, error: { code: "INVALID_INPUT" } });
    expect(people.size).toBe(1);
  });

  it("no genera temporales más cortas que el mínimo", async () => {
    const { directory } = memoryDirectory([OWNER]);
    const result = await inviteOperator(
      { organizationId: ORG, actorMembershipId: OWNER_MEMBERSHIP, name: "Ana", email: "ana@example.com" },
      { directory, hashPassword, generateTemporaryPassword: () => "corta" },
    );
    expect(result).toMatchObject({ ok: false, error: { code: "WEAK_PASSWORD" } });
  });
});

describe("restablecer contraseña", () => {
  it("sustituye la credencial, vuelve a exigir el cambio y devuelve la nueva temporal", async () => {
    const { directory, credentials, revokedSessions } = memoryDirectory([OWNER, { ...OPERATOR, mustChangePassword: false }]);
    const result = await resetOperatorPassword(
      { organizationId: ORG, actorMembershipId: OWNER_MEMBERSHIP, membershipId: OPERATOR_MEMBERSHIP },
      { directory, hashPassword, generateTemporaryPassword: () => "Otra-temporal-99" },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.temporaryPassword).toBe("Otra-temporal-99");
    expect(credentials.get(OPERATOR_USER)).toEqual({ passwordHash: "hash:Otra-temporal-99", mustChangePassword: true });
    expect(revokedSessions).toEqual([OPERATOR_USER]);
  });

  it("no restablece propietarios", async () => {
    const { directory, revokedSessions } = memoryDirectory([OWNER]);
    const result = await resetOperatorPassword(
      { organizationId: ORG, actorMembershipId: OWNER_MEMBERSHIP, membershipId: OWNER_MEMBERSHIP },
      { directory, hashPassword, generateTemporaryPassword: () => TEMP },
    );
    expect(result).toMatchObject({ ok: false, error: { code: "NOT_OPERATOR" } });
    expect(revokedSessions).toEqual([]);
  });

  it("no encuentra membresías de otra organización", async () => {
    const { directory } = memoryDirectory([OPERATOR]);
    const result = await resetOperatorPassword(
      {
        organizationId: "22222222-2222-4222-8222-222222222222",
        actorMembershipId: OWNER_MEMBERSHIP,
        membershipId: OPERATOR_MEMBERSHIP,
      },
      { directory, hashPassword, generateTemporaryPassword: () => TEMP },
    );
    expect(result).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
  });
});

describe("cambio obligatorio de contraseña", () => {
  const pending = { ...OPERATOR, mustChangePassword: true };

  it("con la temporal correcta, guarda la nueva y borra la marca", async () => {
    const { directory, credentials } = memoryDirectory([pending]);
    const result = await changeTemporaryPassword(
      { userId: OPERATOR_USER, currentPassword: TEMP, newPassword: "Nueva-segura-123" },
      { directory, hashPassword, verifyPassword: async () => true },
    );
    expect(result).toEqual({ ok: true, value: { changed: true } });
    expect(credentials.get(OPERATOR_USER)).toEqual({ passwordHash: "hash:Nueva-segura-123", mustChangePassword: false });
  });

  it("con contraseña actual incorrecta no cambia nada", async () => {
    const { directory, credentials } = memoryDirectory([pending]);
    const before = credentials.get(OPERATOR_USER);
    const result = await changeTemporaryPassword(
      { userId: OPERATOR_USER, currentPassword: "equivocada", newPassword: "Nueva-segura-123" },
      { directory, hashPassword, verifyPassword },
    );
    expect(result).toMatchObject({ ok: false, error: { code: "INVALID_CURRENT_PASSWORD" } });
    expect(credentials.get(OPERATOR_USER)).toEqual(before);
  });

  it("sin marca pendiente no permite cambiar por este camino", async () => {
    const { directory } = memoryDirectory([OPERATOR]);
    const result = await changeTemporaryPassword(
      { userId: OPERATOR_USER, currentPassword: "x", newPassword: "Nueva-segura-123" },
      { directory, hashPassword, verifyPassword },
    );
    expect(result).toMatchObject({ ok: false, error: { code: "NOT_PENDING" } });
  });

  it("rechaza una nueva igual a la temporal o demasiado corta", async () => {
    const { directory } = memoryDirectory([pending]);
    const same = await changeTemporaryPassword(
      { userId: OPERATOR_USER, currentPassword: `hash:${TEMP}`, newPassword: `hash:${TEMP}` },
      { directory, hashPassword, verifyPassword: async () => true },
    );
    expect(same).toMatchObject({ ok: false, error: { code: "WEAK_PASSWORD" } });
    const short = await changeTemporaryPassword(
      { userId: OPERATOR_USER, currentPassword: TEMP, newPassword: "corta" },
      { directory, hashPassword, verifyPassword: async () => true },
    );
    expect(short).toMatchObject({ ok: false, error: { code: "WEAK_PASSWORD" } });
  });
});
