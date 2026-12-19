import { describe, expect, it } from "vitest";
import { generateTemporaryPassword } from "./temporary-password";

describe("generateTemporaryPassword", () => {
  it("genera 16 caracteres por defecto, sin caracteres ambiguos y distintos entre sí", () => {
    const a = generateTemporaryPassword();
    const b = generateTemporaryPassword();
    expect(a).toHaveLength(16);
    expect(a).toMatch(/^[A-HJ-NP-Za-km-z2-9]+$/);
    expect(a).not.toBe(b);
  });

  it("respeta la longitud pedida", () => {
    expect(generateTemporaryPassword(12)).toHaveLength(12);
  });
});
