import { describe, expect, it } from "vitest";
import { cuentaActiva } from "./cuenta-activa";
import type { Session } from "./types";

const base: Omit<Session, "source" | "email"> = {
  userId: "u1",
  organizationId: "11111111-1111-4111-8111-111111111111",
  membershipId: "m1",
  role: "operador",
};

describe("cuentaActiva", () => {
  it("sin sesión no hay cuenta que mostrar", () => {
    expect(cuentaActiva(null)).toBeNull();
  });

  it("sesión live: correo, organización activa y rol de la sesión", () => {
    const session: Session = { ...base, email: "ana@example.com", source: "better-auth" };
    expect(cuentaActiva(session)).toEqual({
      correo: "ana@example.com",
      organizacionId: "11111111-1111-4111-8111-111111111111",
      rol: "operador",
    });
  });

  it("recorta el correo; vacío, solo espacios o ausente es null", () => {
    expect(cuentaActiva({ ...base, email: "  ana@example.com ", source: "better-auth" })?.correo).toBe("ana@example.com");
    expect(cuentaActiva({ ...base, email: "   ", source: "better-auth" })?.correo).toBeNull();
    expect(cuentaActiva({ ...base, email: null, source: "better-auth" })?.correo).toBeNull();
    expect(cuentaActiva({ ...base, source: "better-auth" })?.correo).toBeNull();
  });

  it("conserva el rol de administrador", () => {
    const session: Session = { ...base, role: "admin", email: "admin@example.com", source: "better-auth" };
    expect(cuentaActiva(session)?.rol).toBe("admin");
  });
});
