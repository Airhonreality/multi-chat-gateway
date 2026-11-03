import { describe, expect, it } from "vitest";
import { encryptDev, decryptDev, makeFingerprint } from "../src/crypto";

describe("mock: dev crypto", () => {
  it("cifra y descifra correctamente", () => {
    const plain = "mi-secreto-de-prueba";
    const enc = encryptDev(plain);
    expect(enc.ciphertext).toBeDefined();
    expect(enc.iv).toBeDefined();
    expect(enc.authTag).toBeDefined();
    expect(enc.keyVersion).toBe(1);

    const dec = decryptDev(enc);
    expect(dec).toBe(plain);
  });

  it("falla con key_version incorrecta", () => {
    const enc = encryptDev("secreto");
    expect(() => decryptDev({ ...enc, keyVersion: 999 })).toThrow();
  });

  it("fingerprint devuelve los últimos 4 caracteres", () => {
    const fp = makeFingerprint("abcdefgh12345678");
    expect(fp).toBe("5678");
  });
});
