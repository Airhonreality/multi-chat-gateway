import { describe, expect, it } from "vitest";
import { parseCsv, SourceConnectorError } from "../src";

describe("parseCsv", () => {
  it("lee cabecera y registros con comillas, comas internas y saltos de línea", () => {
    const t = parseCsv('a,b,c\n1,"x, y","línea\nnueva"\n', ",");
    expect(t.header).toEqual(["a", "b", "c"]);
    expect(t.records).toEqual([["1", "x, y", "línea\nnueva"]]);
  });

  it("admite escape de comillas dobles, CRLF, BOM y líneas vacías", () => {
    const t = parseCsv('﻿a;b\r\n"dice ""hola""";2\r\n\r\n3;4\r\n', ";");
    expect(t.header).toEqual(["a", "b"]);
    expect(t.records).toEqual([['dice "hola"', "2"], ["3", "4"]]);
  });

  it("conserva celdas vacías y registros con menos columnas para que el conector los marque", () => {
    const t = parseCsv("a,b,c\n1,,3\n4,5\n", ",");
    expect(t.records).toEqual([["1", "", "3"], ["4", "5"]]);
  });

  it.each([
    ["comilla sin cerrar", 'a,b\n1,"abierta\n', "MALFORMED_FILE"],
    ["sin cabecera", "", "MALFORMED_FILE"],
    ["cabecera con columna vacía", "a,,c\n1,2,3\n", "INVALID_HEADER"],
    ["cabecera repetida", "a,a\n1,2\n", "INVALID_HEADER"],
  ] as const)("falla de forma fatal con %s", (_label, text, code) => {
    try {
      parseCsv(text, ",");
      expect.unreachable("debía lanzar");
    } catch (error) {
      expect(error).toBeInstanceOf(SourceConnectorError);
      expect((error as SourceConnectorError).code).toBe(code);
    }
  });
});
