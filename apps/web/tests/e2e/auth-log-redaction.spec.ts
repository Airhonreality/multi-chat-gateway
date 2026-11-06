import { expect, test } from "@playwright/test";
import { REDACTED, isSensitiveKey, redact, redactString } from "../../src/lib/log/redact";
import { createLogger, formatLogLine } from "../../src/lib/log/logger";

/* E12 · hallazgo D: ningún log contiene tokens, claves, cabeceras de autorización ni teléfonos
   completos. Las pruebas cubren claves de objeto, patrones de cadena y el logger completo. */

test.describe("E12 · redacción por nombre de campo", () => {
  test("campos sensibles se redactan y los demás no", () => {
    expect(isSensitiveKey("authorization")).toBe(true);
    expect(isSensitiveKey("apiKey")).toBe(true);
    expect(isSensitiveKey("api_key")).toBe(true);
    expect(isSensitiveKey("ENCRYPTION_MASTER_KEY")).toBe(true);
    expect(isSensitiveKey("AUTH_SECRET")).toBe(true);
    expect(isSensitiveKey("SETUP_TOKEN")).toBe(true);
    expect(isSensitiveKey("password")).toBe(true);
    expect(isSensitiveKey("ciphertext")).toBe(true);
    expect(isSensitiveKey("conversationId")).toBe(false);
    expect(isSensitiveKey("keyVersion")).toBe(false);
    expect(isSensitiveKey("path")).toBe(false);
  });

  test("objetos anidados y arrays: el valor sensible desaparece, la estructura queda", () => {
    const out = redact({
      path: "/api/inbox",
      headers: { authorization: "Bearer abc.def.ghi", accept: "application/json" },
      items: [{ token: "tok-123456789" }, { id: "x" }],
    }) as Record<string, unknown>;
    expect(out.path).toBe("/api/inbox");
    expect(out.headers).toEqual({ authorization: REDACTED, accept: "application/json" });
    expect(out.items).toEqual([{ token: REDACTED }, { id: "x" }]);
  });

  test("errores: se conserva el nombre y el mensaje redactado", () => {
    const out = redact(new Error("fallo con Bearer abc123def456 en la llamada")) as Record<string, unknown>;
    expect(out.name).toBe("Error");
    expect(String(out.message)).not.toContain("abc123def456");
  });
});

test.describe("E12 · redacción por patrón en cadenas", () => {
  test("claves de proveedor y cabeceras Bearer", () => {
    expect(redactString("key sk-ant-api03-ABCDEFGH12345678")).not.toContain("ABCDEFGH12345678");
    expect(redactString("gh token ghp_abcdefghijklmnop12")).not.toContain("abcdefghijklmnop12");
    expect(redactString("AKIAABCDEFGHIJKLMNOP")).toBe(REDACTED);
    expect(redactString("Authorization: Bearer eyJhbGciOi.payload.sig")).not.toContain("eyJhbGciOi");
  });

  test("teléfono completo: se deja solo el final", () => {
    const out = redactString("contacto +34 612 345 678 escribió");
    expect(out).not.toContain("612 345");
    expect(out).not.toContain("345 678");
    expect(out).toContain("78");
    expect(redactString("tel 612345678")).not.toContain("612345678");
  });

  test("UUID, fechas y números cortos se conservan (no son teléfonos)", () => {
    const uuid = "e0000000-0000-4000-8000-000000000001";
    expect(redactString(`conv ${uuid}`)).toBe(`conv ${uuid}`);
    expect(redactString("2026-11-05T15:00:30.773Z")).toBe("2026-11-05T15:00:30.773Z");
    expect(redactString("seq 1234567")).toBe("seq 1234567");
  });
});

test.describe("E12 · logger redactado", () => {
  test("ninguna línea emitida contiene el secreto, el teléfono completo ni la cabecera", () => {
    const lines: string[] = [];
    const logger = createLogger((_level, line) => lines.push(line));
    logger.warn("auth.denied +34 612 345 678", {
      path: "/api/inbox",
      token: "secreto-de-prueba-123",
      authorization: "Bearer abc.def.ghi",
      phone: "+34612345678",
    });
    logger.error("fallo de cuenta sk-ant-api03-SECRETOLARGO00", { detail: { password: "clave-de-prueba" } });

    expect(lines).toHaveLength(2);
    const joined = lines.join("\n");
    for (const forbidden of ["secreto-de-prueba-123", "abc.def.ghi", "612 345", "612345678", "clave-de-prueba", "SECRETOLARGO"]) {
      expect(joined, forbidden).not.toContain(forbidden);
    }
    const first = JSON.parse(lines[0]!);
    expect(first.level).toBe("warn");
    expect(first.path).toBe("/api/inbox");
    expect(first.token).toBe(REDACTED);
  });

  test("formatLogLine produce JSON válido con marca de tiempo", () => {
    const parsed = JSON.parse(formatLogLine("info", "ok", { n: 1 }));
    expect(parsed).toMatchObject({ level: "info", msg: "ok", n: 1 });
    expect(typeof parsed.time).toBe("string");
  });
});
