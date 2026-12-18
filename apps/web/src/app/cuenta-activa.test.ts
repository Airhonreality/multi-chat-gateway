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
  it("sin sesión no renderiza nada (no revela cuenta, organización ni nombre)", () => {
    expect(render(null)).toBe("");
  });

  it("con sesión muestra correo, nombre de la organización activa, su id y el rol", () => {
    const html = render({
      correo: "ana@example.com",
      organizacion: { id: ORG, nombre: "Carpintería Robles" },
      rol: "admin",
    });
    expect(html).toContain("ana@example.com");
    expect(html).toContain("Carpintería Robles");
    expect(html).toContain(ORG);
    expect(html).toContain(strings.account.roles.admin);
    expect(html).toContain(strings.cuentaActiva.organizacion);
    expect(html).toContain(strings.cuentaActiva.rol);
  });

  it("si no se pudo leer el nombre, cae al id de la organización (no a un hueco)", () => {
    const html = render({ correo: null, organizacion: { id: ORG, nombre: null }, rol: "operador" });
    expect(html).toContain(ORG);
    expect(html).toContain(strings.cuentaActiva.sinCorreo);
    expect(html).toContain(strings.account.roles.operador);
    expect(html).not.toContain("null");
  });
});
