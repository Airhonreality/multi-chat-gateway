import { describe, expect, it } from "vitest";
import { destinoSinPermiso, mostrarAvisoSinPermiso, MOTIVO_SIN_PERMISO } from "./permiso-redireccion";

/* NAV-03 / CG-30: el operador sin permiso va a la bandeja con motivo; el aviso solo sale con ese motivo. */
describe("redirección por falta de permiso", () => {
  it("el destino es la bandeja con el motivo sin-permiso", () => {
    expect(destinoSinPermiso()).toBe("/inbox?motivo=sin-permiso");
    expect(destinoSinPermiso()).toBe(`/inbox?motivo=${MOTIVO_SIN_PERMISO}`);
  });

  it("muestra el aviso solo con el motivo sin-permiso", () => {
    expect(mostrarAvisoSinPermiso("sin-permiso")).toBe(true);
    expect(mostrarAvisoSinPermiso(["sin-permiso"])).toBe(true);
    expect(mostrarAvisoSinPermiso(undefined)).toBe(false);
    expect(mostrarAvisoSinPermiso("caducada")).toBe(false);
    expect(mostrarAvisoSinPermiso([])).toBe(false);
  });
});
