import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { strings } from "@/lib/strings";
import { CuentaActivaBloque } from "./cuenta-activa";

const ORG = "11111111-1111-4111-8111-111111111111";

function render(cuenta: Parameters<typeof CuentaActivaBloque>[0]["cuenta"]): string {
  return renderToStaticMarkup(createElement(CuentaActivaBloque, { cuenta }));
}

describe("CuentaActivaBloque", () => {
  it("sin sesión no renderiza nada (no revela cuenta ni organización)", () => {
    expect(render(null)).toBe("");
  });

  it("con sesión muestra correo, organización activa y rol", () => {
    const html = render({ correo: "ana@example.com", organizacionId: ORG, rol: "admin" });
    expect(html).toContain("ana@example.com");
    expect(html).toContain(ORG);
    expect(html).toContain(strings.cuentaActiva.roles.admin);
    expect(html).toContain(strings.cuentaActiva.organizacion);
    expect(html).toContain(strings.cuentaActiva.rol);
  });

  it("sin correo en la sesión muestra el texto de ausencia, no un hueco", () => {
    const html = render({ correo: null, organizacionId: ORG, rol: "operador" });
    expect(html).toContain(strings.cuentaActiva.sinCorreo);
    expect(html).toContain(strings.cuentaActiva.roles.operador);
  });
});
