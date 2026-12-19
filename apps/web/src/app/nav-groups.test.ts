import { describe, expect, it } from "vitest";
import { cuentaEtiqueta, visibleGroups } from "./nav-groups";

const ids = (role: Parameters<typeof visibleGroups>[0]) => visibleGroups(role).map((g) => g.id);
const hrefs = (role: Parameters<typeof visibleGroups>[0], groupId: string) =>
  visibleGroups(role).find((g) => g.id === groupId)?.items.map((i) => i.href) ?? [];

describe("visibleGroups", () => {
  it("operador: un único grupo (Operar), con Catálogo dentro y sin Configurar ni Admin (NAV-02)", () => {
    expect(ids("operador")).toEqual(["nav-operar"]);
    expect(hrefs("operador", "nav-operar")).toContain("/catalog");
  });

  it("admin: ve los tres grupos y Catálogo sigue en Operar", () => {
    expect(ids("admin")).toEqual(["nav-operar", "nav-configurar", "nav-admin"]);
    expect(hrefs("admin", "nav-operar")).toContain("/catalog");
    expect(hrefs("admin", "nav-configurar")).not.toContain("/catalog");
  });

  it("sin rol no hay navegación", () => {
    expect(visibleGroups(null)).toEqual([]);
  });
});

describe("cuentaEtiqueta", () => {
  it("traduce el rol de la sesión", () => {
    expect(cuentaEtiqueta("admin")).toBe("Administrador");
    expect(cuentaEtiqueta("operador")).toBe("Operador");
  });
});
