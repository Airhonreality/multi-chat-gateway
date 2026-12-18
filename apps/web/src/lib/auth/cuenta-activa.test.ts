import { describe, expect, it } from "vitest";
import { cuentaActiva, leerNombreSeguro } from "./cuenta-activa";
import type { Session } from "./types";

const ORG = "11111111-1111-4111-8111-111111111111";

const base: Omit<Session, "source" | "email"> = {
  userId: "u1",
  organizationId: ORG,
  membershipId: "m1",
  role: "operador",
};

describe("cuentaActiva", () => {
  it("sin sesión no hay cuenta que mostrar, tenga o no nombre", () => {
    expect(cuentaActiva(null)).toBeNull();
    expect(cuentaActiva(null, "Carpintería Robles")).toBeNull();
  });

  it("sesión live: correo, organización activa (id y nombre leído) y rol", () => {
    const session: Session = { ...base, email: "ana@example.com", source: "better-auth" };
    expect(cuentaActiva(session, "Carpintería Robles")).toEqual({
      correo: "ana@example.com",
      organizacion: { id: ORG, nombre: "Carpintería Robles" },
      rol: "operador",
    });
  });

  it("sin nombre leído, la organización conserva el id y su nombre queda null (el bloque muestra el id)", () => {
    const session: Session = { ...base, email: "ana@example.com", source: "better-auth" };
    expect(cuentaActiva(session)?.organizacion).toEqual({ id: ORG, nombre: null });
    expect(cuentaActiva(session, "   ")?.organizacion).toEqual({ id: ORG, nombre: null });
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

describe("leerNombreSeguro", () => {
  it("devuelve el nombre que lee la base, recortado", async () => {
    await expect(leerNombreSeguro(async () => "  Carpintería Robles ")).resolves.toBe("Carpintería Robles");
  });

  it("si la lectura falla, no lanza: devuelve null y el bloque cae al id", async () => {
    await expect(
      leerNombreSeguro(async () => {
        throw new Error("base no disponible");
      }),
    ).resolves.toBeNull();
  });

  it("nombre vacío o que no es texto: null", async () => {
    await expect(leerNombreSeguro(async () => "   ")).resolves.toBeNull();
    await expect(leerNombreSeguro(async () => null)).resolves.toBeNull();
  });
});
