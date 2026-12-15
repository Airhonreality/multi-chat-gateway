import { describe, expect, it } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { randomBytes } from "node:crypto";
import { ensurePaired, localStoreKey, pairWithCode, readStoredConfig, StoredConfigUnreadableError, storedConfigPath } from "../src/pairing";
import { encrypt } from "../src/crypto";

function codeFor(fields: { u: string; o: string; g: string; t: string }): string {
  return Buffer.from(JSON.stringify({ v: 1, ...fields }), "utf8").toString("base64url");
}

function tmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "gw-pair-"));
}

const CODE = codeFor({ u: "https://app.test/", o: "org-1", g: "gw-1", t: "token-de-prueba" });

function okFetch(): typeof fetch {
  return (async () =>
    new Response(
      JSON.stringify({ gatewayId: "gw-1", organizationId: "org-1", channelId: "ch-1", sharedSecret: "secreto" }),
      { status: 200 },
    )) as typeof fetch;
}

describe("emparejamiento del gateway", () => {
  it("canjea el código, guarda la configuración con permisos 0600 y la lee después", async () => {
    const dir = tmpDir();
    const stored = await pairWithCode(CODE, dir, okFetch());
    expect(stored.appUrl).toBe("https://app.test");
    expect(Buffer.from(stored.encryptionKey, "base64")).toHaveLength(32);
    expect(readStoredConfig(dir)?.sharedSecret).toBe("secreto");
    const mode = fs.statSync(storedConfigPath(dir)).mode & 0o777;
    expect(mode).toBe(0o600);
  });

  it("llama al endpoint de la app con el código", async () => {
    const dir = tmpDir();
    let seen: { url: string; body: string } | null = null;
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      seen = { url: String(url), body: String(init?.body) };
      return new Response(JSON.stringify({ gatewayId: "gw-1", organizationId: "org-1", channelId: "ch-1", sharedSecret: "s" }), { status: 200 });
    }) as typeof fetch;
    await pairWithCode(CODE, dir, fetchImpl);
    expect(seen).toEqual({ url: "https://app.test/api/gateway/pair", body: JSON.stringify({ code: CODE }) });
  });

  it("un código caducado da un mensaje accionable y no guarda nada", async () => {
    const dir = tmpDir();
    const fetchImpl = (async () => new Response(JSON.stringify({ code: "PAIRING_EXPIRED" }), { status: 410 })) as typeof fetch;
    await expect(pairWithCode(CODE, dir, fetchImpl)).rejects.toThrow(/caducó/);
    expect(readStoredConfig(dir)).toBeNull();
  });

  it("sin código ni configuración no empareja", async () => {
    const dir = tmpDir();
    expect(await ensurePaired({}, dir, okFetch())).toBe("none");
    expect(await ensurePaired({ GATEWAY_PAIRING_CODE: CODE, GATEWAY_ID: "x" }, dir, okFetch())).toBe("none");
  });

  it("con configuración guardada no vuelve a canjear", async () => {
    const dir = tmpDir();
    await pairWithCode(CODE, dir, okFetch());
    let calls = 0;
    const fetchImpl = (async () => {
      calls++;
      return new Response("{}", { status: 200 });
    }) as typeof fetch;
    expect(await ensurePaired({ GATEWAY_PAIRING_CODE: CODE }, dir, fetchImpl)).toBe("stored");
    expect(calls).toBe(0);
  });

  it("con un código de otro gateway re-empareja y conserva la clave de cifrado de la sesión", async () => {
    const dir = tmpDir();
    const primera = await pairWithCode(CODE, dir, okFetch());
    const otroCodigo = codeFor({ u: "https://app.test/", o: "org-1", g: "gw-2", t: "token-nuevo" });
    const fetchImpl = (async () =>
      new Response(
        JSON.stringify({ gatewayId: "gw-2", organizationId: "org-1", channelId: "ch-2", sharedSecret: "secreto-2" }),
        { status: 200 },
      )) as typeof fetch;
    expect(await ensurePaired({ GATEWAY_PAIRING_CODE: otroCodigo }, dir, fetchImpl)).toBe("paired");
    const guardada = readStoredConfig(dir);
    expect(guardada?.gatewayId).toBe("gw-2");
    expect(guardada?.sharedSecret).toBe("secreto-2");
    expect(guardada?.encryptionKey).toBe(primera.encryptionKey);
  });

  it("el fichero guardado no contiene el secreto compartido ni la clave en claro", async () => {
    const dir = tmpDir();
    const stored = await pairWithCode(CODE, dir, okFetch());
    const raw = fs.readFileSync(storedConfigPath(dir), "utf8");
    expect(raw).not.toContain("secreto");
    expect(raw).not.toContain(stored.encryptionKey);
    expect(raw.startsWith("{")).toBe(false);
  });

  it("migra un gateway.json en claro de una versión anterior y lo deja cifrado", async () => {
    const dir = tmpDir();
    const legacy = {
      appUrl: "https://app.test",
      gatewayId: "gw-1",
      organizationId: "org-1",
      channelId: "ch-1",
      sharedSecret: "secreto-antiguo",
      encryptionKey: randomBytes(32).toString("base64"),
    };
    fs.writeFileSync(storedConfigPath(dir), JSON.stringify(legacy), { mode: 0o600 });
    expect(readStoredConfig(dir)?.sharedSecret).toBe("secreto-antiguo");
    const raw = fs.readFileSync(storedConfigPath(dir), "utf8");
    expect(raw).not.toContain("secreto-antiguo");
    expect(readStoredConfig(dir)?.sharedSecret).toBe("secreto-antiguo");
  });

  it("un fichero ilegible lanza un error accionable", async () => {
    const dir = tmpDir();
    await pairWithCode(CODE, dir, okFetch());
    const bytes = fs.readFileSync(storedConfigPath(dir));
    bytes[bytes.length - 1] = (bytes[bytes.length - 1] ?? 0) ^ 0xff;
    fs.writeFileSync(storedConfigPath(dir), bytes);
    expect(() => readStoredConfig(dir)).toThrow(StoredConfigUnreadableError);
  });

  it("un cifrado cuyo IV empieza por 0x7b se lee como cifrado, no como legado en claro", () => {
    const dir = tmpDir();
    const key = localStoreKey();
    const config = {
      appUrl: "http://x",
      gatewayId: "gw",
      organizationId: "org",
      channelId: "ch",
      sharedSecret: "secreto",
      encryptionKey: "k".repeat(64),
    };
    let hits = 0;
    for (let i = 0; i < 100_000 && hits < 20; i += 1) {
      const ciphertext = encrypt(key, JSON.stringify(config));
      if (ciphertext[0] !== 0x7b) continue;
      hits += 1;
      fs.writeFileSync(storedConfigPath(dir), ciphertext);
      expect(readStoredConfig(dir)?.sharedSecret).toBe("secreto");
    }
    expect(hits).toBe(20);
  });

  it("con un fichero ilegible y un código nuevo, re-empareja", async () => {
    const dir = tmpDir();
    fs.writeFileSync(storedConfigPath(dir), randomBytes(64));
    expect(await ensurePaired({ GATEWAY_PAIRING_CODE: CODE }, dir, okFetch())).toBe("paired");
    expect(readStoredConfig(dir)?.sharedSecret).toBe("secreto");
  });
});
