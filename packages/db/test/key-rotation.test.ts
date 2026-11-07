import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PgliteDbClient } from "../src/connection";
import * as schema from "../src/schema";
import { createDecipheriv } from "node:crypto";
import {
  fingerprintOf,
  generateMasterKey,
  masterKeyFingerprint,
  openSecret,
  parseMasterKey,
  rotateMasterKey,
  sealSecret,
  verifyMasterKeyRotation,
  type MasterKey,
} from "../src/key-rotation";
import { openMigrated } from "./helpers";

/* E13 · rotación de la clave maestra (doc 06, §4.3). Pruebas con PGlite: siembra de secretos
   cifrados con la clave 1, rotación a la clave 2, verificación y comprobación de que la clave
   anterior ya no descifra. Los valores son sintéticos. */

const PLAINTEXTS = ["valor-prueba-uno-no-real", "valor-prueba-dos-no-real", "valor-prueba-tres-no-real", "valor-prueba-cuatro-no-real", "valor-prueba-cinco-no-real"];

let client: PgliteDbClient;
let orgId: string;
let oldKey: MasterKey;
let newKey: MasterKey;
const seededIds: string[] = [];

async function seed(keyVersion: number, key: MasterKey, values: string[], revokedIndex?: number): Promise<void> {
  for (const [index, value] of values.entries()) {
    const name = `canal.prueba.${index}.${randomUUID().slice(0, 8)}`;
    const sealed = sealSecret({ organizationId: orgId, name, plaintext: value }, key, keyVersion);
    const [row] = await client.db
      .insert(schema.secrets)
      .values({
        organizationId: orgId,
        name,
        ownerType: "platform",
        ciphertext: sealed.ciphertext,
        iv: sealed.iv,
        authTag: sealed.authTag,
        keyVersion: sealed.keyVersion,
        fingerprint: sealed.fingerprint,
        revokedAt: index === revokedIndex ? new Date() : null,
      })
      .returning({ id: schema.secrets.id });
    seededIds.push(row!.id);
  }
}

async function allRows() {
  return client.db.select().from(schema.secrets);
}

beforeAll(async () => {
  client = await openMigrated();
  const [org] = await client.db
    .insert(schema.organizations)
    .values({ name: "Organización de prueba de rotación", timezone: "UTC" })
    .returning({ id: schema.organizations.id });
  orgId = org!.id;
  oldKey = parseMasterKey(Buffer.alloc(32, 1).toString("base64"));
  newKey = parseMasterKey(Buffer.alloc(32, 2).toString("base64"));
  await seed(1, oldKey, PLAINTEXTS, 4);
});

afterAll(async () => {
  await client?.close();
});

describe("claves y formato", () => {
  it("parseMasterKey acepta solo 32 bytes en base64 canónico", () => {
    expect(parseMasterKey(generateMasterKey().toString("base64"))).toHaveLength(32);
    expect(() => parseMasterKey(Buffer.alloc(16).toString("base64"))).toThrow(/32 bytes/);
    expect(() => parseMasterKey("no-es-base64-de-32-bytes")).toThrow(/base64|32 bytes/);
  });

  it("la huella no revela la clave completa", () => {
    const key = generateMasterKey();
    const fp = masterKeyFingerprint(key);
    expect(fp.startsWith("…")).toBe(true);
    expect(fp.length).toBe(5);
  });

  it("dos claves generadas son distintas", () => {
    expect(generateMasterKey().equals(generateMasterKey())).toBe(false);
  });
});

describe("rotación de secrets (PGlite)", () => {
  it("antes de rotar, todas las filas descifran con la clave 1", async () => {
    const rows = await allRows();
    expect(rows).toHaveLength(PLAINTEXTS.length);
    for (const row of rows) {
      expect(row.keyVersion).toBe(1);
      expect(openSecret(row, new Map([[1, oldKey]]))).toBeTruthy();
    }
  });

  it("rotación en lotes pequeños: re-cifra todas las filas, incluidas las revocadas", async () => {
    const report = await rotateMasterKey(client.db, { oldKey, newKey, fromVersion: 1, toVersion: 2, batchSize: 2 });
    expect(report).toMatchObject({ total: PLAINTEXTS.length, rotated: PLAINTEXTS.length, alreadyCurrent: 0, batches: 3 });
  });

  it("la verificación pasa y la lectura con la clave nueva devuelve los valores originales", async () => {
    const verification = await verifyMasterKeyRotation(client.db, { newKey, toVersion: 2 });
    expect(verification).toEqual({ total: PLAINTEXTS.length, current: PLAINTEXTS.length, pending: 0, undecryptable: 0, ok: true });

    const rows = await allRows();
    const plain = rows.map((row) => openSecret(row, new Map([[2, newKey]])));
    expect(plain.sort()).toEqual([...PLAINTEXTS].sort());
    expect(rows.every((row) => row.rotatedAt !== null)).toBe(true);
    // La huella se recalcula con la clave nueva (es un HMAC con la clave maestra).
    for (const row of rows) {
      expect(row.fingerprint).toBe(fingerprintOf(newKey, openSecret(row, new Map([[2, newKey]]))));
    }
  });

  it("la clave anterior ya no descifra ninguna fila", async () => {
    const rows = await allRows();
    for (const row of rows) {
      expect(() => openSecret(row, new Map([[row.keyVersion, oldKey]]))).toThrow();
    }
  });

  it("idempotente: una segunda ejecución no cambia nada", async () => {
    const before = await allRows();
    const report = await rotateMasterKey(client.db, { oldKey, newKey, fromVersion: 1, toVersion: 2 });
    expect(report).toMatchObject({ rotated: 0, alreadyCurrent: PLAINTEXTS.length, batches: 0 });
    const after = await allRows();
    expect(after.map((r) => r.ciphertext)).toEqual(before.map((r) => r.ciphertext));
  });

  it("verificación detecta una fila alterada", async () => {
    const [victim] = await allRows();
    await client.db.update(schema.secrets).set({ authTag: Buffer.alloc(16, 9).toString("base64") }).where(eq(schema.secrets.id, victim!.id));
    const verification = await verifyMasterKeyRotation(client.db, { newKey, toVersion: 2 });
    expect(verification.ok).toBe(false);
    expect(verification.undecryptable).toBe(1);
    // Restaura la fila para no afectar a los casos siguientes.
    const sealed = sealSecret({ organizationId: victim!.organizationId, name: victim!.name, plaintext: openSecret(victim!, new Map([[2, newKey]])) }, newKey, 2);
    await client.db
      .update(schema.secrets)
      .set({ ciphertext: sealed.ciphertext, iv: sealed.iv, authTag: sealed.authTag })
      .where(eq(schema.secrets.id, victim!.id));
    expect((await verifyMasterKeyRotation(client.db, { newKey, toVersion: 2 })).ok).toBe(true);
  });
});

describe("reanudación tras una interrupción", () => {
  it("si se corta entre lotes, la siguiente ejecución completa lo pendiente", async () => {
    const resumeDb = await openMigrated();
    try {
      const oldK = parseMasterKey(Buffer.alloc(32, 3).toString("base64"));
      const newK = parseMasterKey(Buffer.alloc(32, 4).toString("base64"));
      const [org] = await resumeDb.db
        .insert(schema.organizations)
        .values({ name: "Organización de reanudación", timezone: "UTC" })
        .returning({ id: schema.organizations.id });
      for (const [index, value] of ["uno", "dos", "tres", "cuatro", "cinco"].entries()) {
        const sealed = sealSecret({ organizationId: org!.id, name: `reanuda.${index}`, plaintext: `reanuda-${value}` }, oldK, 1);
        await resumeDb.db.insert(schema.secrets).values({
          organizationId: org!.id,
          name: `reanuda.${index}`,
          ownerType: "platform",
          ciphertext: sealed.ciphertext,
          iv: sealed.iv,
          authTag: sealed.authTag,
          keyVersion: 1,
          fingerprint: sealed.fingerprint,
        });
      }

      await expect(
        rotateMasterKey(resumeDb.db, {
          oldKey: oldK,
          newKey: newK,
          fromVersion: 1,
          toVersion: 2,
          batchSize: 2,
          afterBatch: ({ batches }) => {
            if (batches === 1) throw new Error("interrupción simulada");
          },
        }),
      ).rejects.toThrow("interrupción simulada");

      const mixed = await resumeDb.db.select().from(schema.secrets);
      expect(mixed.filter((r) => r.keyVersion === 2)).toHaveLength(2);
      expect(mixed.filter((r) => r.keyVersion === 1)).toHaveLength(3);

      const resumed = await rotateMasterKey(resumeDb.db, { oldKey: oldK, newKey: newK, fromVersion: 1, toVersion: 2, batchSize: 2 });
      expect(resumed).toMatchObject({ rotated: 3, alreadyCurrent: 2 });
      expect((await verifyMasterKeyRotation(resumeDb.db, { newKey: newK, toVersion: 2 })).ok).toBe(true);
    } finally {
      await resumeDb.close();
    }
  });
});

describe("formato compatible con secrets-crypto.ts", () => {
  it("el AAD es <organización>|<nombre>|v<versión> y la huella es HMAC con la clave", async () => {
    const k = parseMasterKey(Buffer.alloc(32, 5).toString("base64"));
    const organizationId = randomUUID();
    const name = "channel.cloud_api.access_token";
    const stored = sealSecret({ organizationId, name, plaintext: "token-prueba-no-real-compat" }, k, 1);
    // Abrir a mano con el AAD documentado: si el formato cambiara, esta prueba fallaría.
    const decipher = createDecipheriv("aes-256-gcm", k, Buffer.from(stored.iv, "base64"));
    decipher.setAAD(Buffer.from(`${organizationId}|${name}|v1`, "utf8"));
    decipher.setAuthTag(Buffer.from(stored.authTag, "base64"));
    const plain = Buffer.concat([decipher.update(Buffer.from(stored.ciphertext, "base64")), decipher.final()]).toString("utf8");
    expect(plain).toBe("token-prueba-no-real-compat");
    expect(stored.fingerprint).toBe(fingerprintOf(k, "token-prueba-no-real-compat"));
    expect(stored.fingerprint).toMatch(/^[0-9a-f]{8}$/);
  });
});

describe("rechazos antes de modificar nada", () => {
  it("una fila con versión desconocida aborta sin cambios", async () => {
    const otherDb = await openMigrated();
    try {
      const [org] = await otherDb.db
        .insert(schema.organizations)
        .values({ name: "Organización con versión rara", timezone: "UTC" })
        .returning({ id: schema.organizations.id });
      const rara = sealSecret({ organizationId: org!.id, name: "version.rara", plaintext: "valor-prueba-version-rara" }, oldKey, 7);
      await otherDb.db.insert(schema.secrets).values({ ownerType: "platform", ...rara });
      const normal = sealSecret({ organizationId: org!.id, name: "version.normal", plaintext: "valor-prueba-normal" }, oldKey, 1);
      await otherDb.db.insert(schema.secrets).values({ ownerType: "platform", ...normal });
      await expect(rotateMasterKey(otherDb.db, { oldKey, newKey, fromVersion: 1, toVersion: 2 })).rejects.toThrow(/sin clave conocida/);
      const rows = await otherDb.db.select().from(schema.secrets);
      expect(rows.filter((r) => r.keyVersion === 1)).toHaveLength(1);
    } finally {
      await otherDb.close();
    }
  });

  it("rechaza clave nueva igual a la anterior y versiones no crecientes", async () => {
    await expect(rotateMasterKey(client.db, { oldKey, newKey: oldKey, fromVersion: 1, toVersion: 2 })).rejects.toThrow(/igual/);
    await expect(rotateMasterKey(client.db, { oldKey, newKey, fromVersion: 2, toVersion: 2 })).rejects.toThrow(/mayor/);
  });
});
