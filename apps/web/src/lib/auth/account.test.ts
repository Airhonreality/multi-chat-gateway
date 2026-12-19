import { describe, expect, it } from "vitest";
import { accountIdentity, displayName } from "./account";
import type { Session } from "./types";

const base: Omit<Session, "source" | "name"> = {
  userId: "u1",
  organizationId: "o1",
  membershipId: "m1",
  role: "operador",
};

describe("displayName", () => {
  it("recorta espacios y deja el nombre", () => {
    expect(displayName("  Ana Pérez ")).toBe("Ana Pérez");
  });

  it("vacío, solo espacios o no texto son null", () => {
    expect(displayName("")).toBeNull();
    expect(displayName("   ")).toBeNull();
    expect(displayName(undefined)).toBeNull();
    expect(displayName(null)).toBeNull();
    expect(displayName(42)).toBeNull();
  });
});

describe("accountIdentity", () => {
  it("sin sesión no hay identidad (no hay menú de cuenta ni navegación)", () => {
    expect(accountIdentity(null)).toBeNull();
  });

  it("sesión live: nombre, rol y cierre de sesión activo", () => {
    const session: Session = { ...base, name: "Ana Pérez", source: "better-auth" };
    expect(accountIdentity(session)).toEqual({ role: "operador", name: "Ana Pérez", canSignOut: true });
  });

  it("sesión live sin nombre: el nombre es null pero el cierre sigue activo", () => {
    const session: Session = { ...base, name: null, source: "better-auth" };
    expect(accountIdentity(session)).toEqual({ role: "operador", name: null, canSignOut: true });
  });

  it("sesión de mock: sin cierre de sesión y con el nombre del fixture", () => {
    const session: Session = { ...base, name: "Usuario de demostración (mock)", source: "mock-session-port" };
    expect(accountIdentity(session)).toEqual({
      role: "operador",
      name: "Usuario de demostración (mock)",
      canSignOut: false,
    });
  });
});
