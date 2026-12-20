import { describe, expect, it } from "vitest";
import { esErrorTransitorio } from "./errores-transitorios";

/** Error con código, como los que lanzan Node y el driver de PostgreSQL. */
function conCodigo(codigo: string): Error {
  return Object.assign(new Error(`fallo ${codigo}`), { code: codigo });
}

describe("esErrorTransitorio: lista explícita de fallos de red y de base no disponible (D102)", () => {
  it.each(["ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "EPIPE", "EAI_AGAIN"])("la red (%s) es transitoria", (codigo) => {
    expect(esErrorTransitorio(conCodigo(codigo))).toBe(true);
  });

  it.each(["57P01", "57P02", "57P03", "08000", "08006", "08P01"])(
    "la base no disponible o la conexión de PostgreSQL (%s) es transitoria",
    (codigo) => {
      expect(esErrorTransitorio(conCodigo(codigo))).toBe(true);
    },
  );

  it("busca el código también en la causa, donde el ORM envuelve el error de PostgreSQL", () => {
    expect(esErrorTransitorio(Object.assign(new Error("Failed query"), { cause: conCodigo("08006") }))).toBe(true);
  });

  it.each(["23505", "23502", "42601"])("un error de datos o de consulta (%s) no es transitorio", (codigo) => {
    expect(esErrorTransitorio(conCodigo(codigo))).toBe(false);
  });

  it("lo desconocido no es transitorio: sin código, código fuera de la lista o un valor que no es un error", () => {
    expect(esErrorTransitorio(new TypeError("mensaje que siempre falla"))).toBe(false);
    expect(esErrorTransitorio(conCodigo("ENOSPC"))).toBe(false);
    expect(esErrorTransitorio(undefined)).toBe(false);
    expect(esErrorTransitorio("ECONNREFUSED")).toBe(false);
  });
});
