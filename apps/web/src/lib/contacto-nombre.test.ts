import { describe, expect, it } from "vitest";
import { nombreVisibleContacto } from "./contacto-nombre";

/** Nombre que muestra la UI: el nombre real, o el teléfono si no hay nombre real. Nunca un handle ni un número. */
describe("nombreVisibleContacto: lo que la UI muestra para un contacto", () => {
  const TELEFONO = "+573126314409";

  it("muestra el nombre real cuando lo hay", () => {
    expect(nombreVisibleContacto({ displayName: "Ana García", phoneE164: TELEFONO })).toBe("Ana García");
  });

  it("muestra el teléfono si el nombre es un handle (datos antiguos incluidos)", () => {
    expect(nombreVisibleContacto({ displayName: "@usuario", phoneE164: TELEFONO })).toBe(TELEFONO);
  });

  it("muestra el teléfono si el nombre está vacío o es la marca '(sin nombre)'", () => {
    expect(nombreVisibleContacto({ displayName: "", phoneE164: TELEFONO })).toBe(TELEFONO);
    expect(nombreVisibleContacto({ displayName: "(sin nombre)", phoneE164: TELEFONO })).toBe(TELEFONO);
  });

  it("muestra el teléfono si el nombre es un número (identificador, no nombre)", () => {
    expect(nombreVisibleContacto({ displayName: "573126314409", phoneE164: TELEFONO })).toBe(TELEFONO);
  });

  it("un número corto no se muestra como nombre: cae al teléfono", () => {
    expect(nombreVisibleContacto({ displayName: "1234", phoneE164: TELEFONO })).toBe(TELEFONO);
  });

  it("(I-N2) sin nombre real ni teléfono se muestra '(sin nombre)'", () => {
    expect(nombreVisibleContacto({ displayName: null, phoneE164: null })).toBe("(sin nombre)");
    expect(nombreVisibleContacto({ displayName: "@usuario", phoneE164: null })).toBe("(sin nombre)");
    expect(nombreVisibleContacto({ displayName: "", phoneE164: null })).toBe("(sin nombre)");
  });
});
