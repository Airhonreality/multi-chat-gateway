import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { randomBytes } from "node:crypto";
import { type DbClient, openDatabase } from "../src/connection";
import { migrateDatabase } from "../src/migrate";
import * as schema from "../src/schema";
import {
  decryptSecret,
  encryptSecret,
  fingerprintOf,
  parseMasterKey,
} from "../src/secrets-crypto";
import { DrizzleSecretsPort } from "../src/secrets-port";
import { InstanceRepository, InstallationStateError } from "../src/instance-repo";

/*
 * E13 · administración de la instancia: cifrado de secretos de nivel 1 (AES-256-GCM, key_version,
 * huella) y puerto real de secretos sobre PGlite con todas las migraciones. Los valores son de
 * prueba y no existen en ningún proveedor.
 */

const ORG = "11111111-1111-4111-8111-111111111111";
const OTHER_ORG = "22222222-2222-4222-8222-222222222222";
const SECRET_VALUE = "valor-de-prueba-no-real-7F3K9";

describe("E13: cifrado de secretos (unidad)", () => {
  const key = randomBytes(32);

  it("descifra lo que cifró y el texto cifrado no contiene el valor", () => {
    const sealed = encryptSecret(key, { organizationId: ORG, name: "ai.anthropic.api_key", plaintext: SECRET_VALUE });
    expect(sealed.ciphertext.toString("utf8")).not.toContain(SECRET_VALUE);
    expect(sealed.ciphertext.toString("base64")).not.toContain(SECRET_VALUE);
    expect(sealed.iv.length).toBe(12);
    expect(sealed.keyVersion).toBe(1);
    const plain = decryptSecret(key, { organizationId: ORG, name: "ai.anthropic.api_key", ...sealed });
    expect(plain).toBe(SECRET_VALUE);
  });

  it("dos cifrados del mismo valor no son iguales (IV aleatorio)", () => {
    const a = encryptSecret(key, { organizationId: ORG, name: "n", plaintext: SECRET_VALUE });
    const b = encryptSecret(key, { organizationId: ORG, name: "n", plaintext: SECRET_VALUE });
    expect(a.iv.equals(b.iv)).toBe(false);
    expect(a.ciphertext.equals(b.ciphertext)).toBe(false);
  });

  it("la huella es determinista, corta y no es el sufijo en claro", () => {
    const fp = fingerprintOf(key, SECRET_VALUE);
    expect(fp).toMatch(/^[0-9a-f]{8}$/);
    expect(fp).toBe(fingerprintOf(key, SECRET_VALUE));
    expect(fp).not.toBe(SECRET_VALUE.slice(-4));
    expect(fingerprintOf(randomBytes(32), SECRET_VALUE)).not.toBe(fp);
    const sealed = encryptSecret(key, { organizationId: ORG, name: "n", plaintext: SECRET_VALUE });
    expect(sealed.fingerprint).toBe(fp);
  });

  it("falla si cambia la organización o el nombre (AAD), si el texto cifrado se altera o si la clave es otra", () => {
    const sealed = encryptSecret(key, { organizationId: ORG, name: "n", plaintext: SECRET_VALUE });
    expect(() => decryptSecret(key, { organizationId: OTHER_ORG, name: "n", ...sealed })).toThrow();
    expect(() => decryptSecret(key, { organizationId: ORG, name: "otro", ...sealed })).toThrow();
    const tampered = Buffer.from(sealed.ciphertext);
    tampered[0] = (tampered[0] ?? 0) ^ 1;
    expect(() => decryptSecret(key, { organizationId: ORG, name: "n", ...sealed, ciphertext: tampered })).toThrow();
    expect(() => decryptSecret(randomBytes(32), { organizationId: ORG, name: "n", ...sealed })).toThrow();
    expect(() => decryptSecret(key, { organizationId: ORG, name: "n", ...sealed, keyVersion: 2 })).toThrow(/key_version/);
  });

  it("rechaza valores vacíos y claves de longitud incorrecta", () => {
    expect(() => encryptSecret(key, { organizationId: ORG, name: "n", plaintext: "" })).toThrow();
    expect(() => encryptSecret(randomBytes(16), { organizationId: ORG, name: "n", plaintext: "x" })).toThrow();
    expect(() => parseMasterKey(undefined)).toThrow(/no está definida/);
    expect(() => parseMasterKey(randomBytes(24).toString("base64"))).toThrow(/32 bytes/);
    expect(() => parseMasterKey("no base64 !!")).toThrow(/no es base64/);
    expect(parseMasterKey(randomBytes(32).toString("base64")).length).toBe(32);
  });
});

describe("E13: puerto real de secretos y repositorio de instalación (PGlite)", () => {
  let client: DbClient;
  let port: DrizzleSecretsPort;
  let repo: InstanceRepository;
  const masterKey = randomBytes(32);

  beforeEach(async () => {
    client = await openDatabase();
    await migrateDatabase(client);
    port = new DrizzleSecretsPort(client.db, masterKey);
    repo = new InstanceRepository(client.db);
    await repo.ensureInstallation(1);
  });

  afterEach(async () => {
    await client.close();
  });

  async function owner(name = "Agencia de prueba") {
    return repo.createOwner({
      organizationName: name,
      timezone: "Europe/Madrid",
      email: `owner-${randomBytes(4).toString("hex")}@example.com`,
      name: "Propietario de prueba",
      passwordHash: "hash-de-prueba",
    });
  }

  it("guarda cifrado, lee el valor con el puerto de infraestructura y no lo expone en metadatos", async () => {
    const { organizationId, membershipId } = await owner();
    const put = await port.put({ organizationId, name: "ai.anthropic.api_key" }, SECRET_VALUE, { membershipId });
    expect(put.replaced).toBe(false);
    expect(put.keyVersion).toBe(1);
    expect(put.fingerprint).toMatch(/^[0-9a-f]{8}$/);

    expect(await port.get({ organizationId, name: "ai.anthropic.api_key" })).toBe(SECRET_VALUE);

    const meta = await port.meta({ organizationId, name: "ai.anthropic.api_key" });
    expect(meta).toMatchObject({ name: "ai.anthropic.api_key", keyVersion: 1, fingerprint: put.fingerprint });
    expect(JSON.stringify(meta)).not.toContain(SECRET_VALUE);
  });

  it("la fila de la base no contiene el valor en claro, ni en ninguna columna de la tabla", async () => {
    const { organizationId, membershipId } = await owner();
    await port.put({ organizationId, name: "channel.cloud_api.access_token" }, SECRET_VALUE, { membershipId });
    const rows = await client.db.select().from(schema.secrets);
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toContain(SECRET_VALUE);
    expect(rows[0]!.keyVersion).toBe(1);
  });

  it("la auditoría registra alta y rotación sin el valor", async () => {
    const { organizationId, membershipId } = await owner();
    await port.put({ organizationId, name: "channel.cloud_api.app_secret" }, SECRET_VALUE, { membershipId });
    const second = "segundo-valor-de-prueba-Q8Z";
    const rotated = await port.put({ organizationId, name: "channel.cloud_api.app_secret" }, second, { membershipId });
    expect(rotated.replaced).toBe(true);
    expect(await port.get({ organizationId, name: "channel.cloud_api.app_secret" })).toBe(second);

    const audit = await client.db.select().from(schema.auditLog);
    const actions = audit.map((row) => row.action);
    expect(actions).toEqual(expect.arrayContaining(["setup.owner_created", "secret.created", "secret.rotated"]));
    const text = JSON.stringify(audit);
    expect(text).not.toContain(SECRET_VALUE);
    expect(text).not.toContain(second);
  });

  it("revocar deja el secreto sin valor y sin lectura posible", async () => {
    const { organizationId, membershipId } = await owner();
    await port.put({ organizationId, name: "ai.anthropic.api_key" }, SECRET_VALUE, { membershipId });
    expect(await port.revoke({ organizationId, name: "ai.anthropic.api_key" })).toBe(true);
    expect(await port.revoke({ organizationId, name: "ai.anthropic.api_key" })).toBe(false);
    await expect(port.get({ organizationId, name: "ai.anthropic.api_key" })).rejects.toThrow(/no configurado/);
    expect(await port.meta({ organizationId, name: "ai.anthropic.api_key" })).toBeNull();
  });

  it("un secreto de otra organización no se lee (aislamiento)", async () => {
    const a = await owner("Organización A");
    // Una instancia con dos organizaciones no pasa por createOwner (solo hay un propietario): se inserta directamente.
    await client.db.insert(schema.organizations).values({ id: OTHER_ORG, name: "Organización B", timezone: "UTC" });
    await port.put({ organizationId: a.organizationId, name: "ai.anthropic.api_key" }, SECRET_VALUE, { membershipId: a.membershipId });
    await expect(port.get({ organizationId: OTHER_ORG, name: "ai.anthropic.api_key" })).rejects.toThrow(/no configurado/);
    expect(await port.meta({ organizationId: OTHER_ORG, name: "ai.anthropic.api_key" })).toBeNull();
  });

  it("solo hay un propietario: la segunda creación no escribe nada", async () => {
    await owner();
    await expect(owner()).rejects.toBeInstanceOf(InstallationStateError);
    expect(await client.db.select().from(schema.memberships)).toHaveLength(1);
    expect(await client.db.select().from(schema.user)).toHaveLength(1);
  });

  it("la instalación pasa pending -> owner_created -> completed, y no se puede completar dos veces", async () => {
    expect((await repo.getInstallation())?.status).toBe("pending");
    const { organizationId, membershipId } = await owner();
    expect((await repo.getInstallation())?.status).toBe("owner_created");
    await repo.completeInstallation(organizationId, membershipId);
    const done = await repo.getInstallation();
    expect(done?.status).toBe("completed");
    expect(done?.completedAt).toBeInstanceOf(Date);
    await expect(repo.completeInstallation(organizationId, membershipId)).rejects.toBeInstanceOf(InstallationStateError);
  });
});
