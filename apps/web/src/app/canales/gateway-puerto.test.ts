import { describe, expect, it } from "vitest";
import { interpretarPuertoGateway, PUERTO_GATEWAY_DEFECTO } from "./gateway-puerto";

describe("interpretarPuertoGateway (MCG_GATEWAY_PORT)", () => {
  it("el puerto por defecto del gateway sigue siendo 8080", () => {
    expect(PUERTO_GATEWAY_DEFECTO).toBe(8080);
  });

  it("sin variable o vacía vale 8080", () => {
    expect(interpretarPuertoGateway(undefined)).toEqual({ ok: true, puerto: 8080 });
    expect(interpretarPuertoGateway("")).toEqual({ ok: true, puerto: 8080 });
    expect(interpretarPuertoGateway("   ")).toEqual({ ok: true, puerto: 8080 });
  });

  it("un número entre 1 y 65535 se acepta (con espacios alrededor)", () => {
    expect(interpretarPuertoGateway("8091")).toEqual({ ok: true, puerto: 8091 });
    expect(interpretarPuertoGateway(" 65535 ")).toEqual({ ok: true, puerto: 65535 });
    expect(interpretarPuertoGateway("1")).toEqual({ ok: true, puerto: 1 });
  });

  it("un valor no válido es error y nunca cae en silencio a 8080", () => {
    for (const malo of ["abc", "0", "65536", "-1", "80.5", "8091x", "123456"]) {
      const r = interpretarPuertoGateway(malo);
      expect(r.ok, malo).toBe(false);
      if (!r.ok) expect(r.error).toContain("MCG_GATEWAY_PORT");
    }
  });
});
