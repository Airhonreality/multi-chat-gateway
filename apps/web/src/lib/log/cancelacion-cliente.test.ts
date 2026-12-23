import { describe, expect, it } from "vitest";
import { esCancelacionDelCliente } from "./cancelacion-cliente";

function conCodigo(message: string, name: string, code?: string): Error {
  const error = new Error(message);
  error.name = name;
  if (code !== undefined) Object.assign(error, { code });
  return error;
}

describe("esCancelacionDelCliente", () => {
  it("reconoce la conexión cerrada a mitad de la petición (aborted con ECONNRESET)", () => {
    expect(esCancelacionDelCliente(conCodigo("aborted", "Error", "ECONNRESET"))).toBe(true);
  });

  it("reconoce una cancelación por señal (AbortError)", () => {
    expect(esCancelacionDelCliente(conCodigo("The operation was aborted", "AbortError"))).toBe(true);
  });

  it("no toma por cancelación un error real de la aplicación", () => {
    expect(esCancelacionDelCliente(conCodigo("connect ECONNREFUSED", "Error", "ECONNREFUSED"))).toBe(false);
    expect(esCancelacionDelCliente(new Error("Cannot read properties of undefined"))).toBe(false);
  });

  it("un mensaje 'aborted' sin el código de conexión no basta", () => {
    expect(esCancelacionDelCliente(new Error("aborted"))).toBe(false);
  });

  it("valores que no son errores no cuentan como cancelación", () => {
    expect(esCancelacionDelCliente(undefined)).toBe(false);
    expect(esCancelacionDelCliente(null)).toBe(false);
    expect(esCancelacionDelCliente("aborted")).toBe(false);
  });
});
