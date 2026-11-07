import { createCipheriv, createDecipheriv, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { and, asc, count, eq, sql } from "drizzle-orm";
import type { Db } from "./connection";
import * as schema from "./schema";

/**
 * Rotación de la clave maestra de la tabla `secrets` (E13, calidad; doc 06, §4.3).
 *
 * Formato de cada secreto de nivel 1, idéntico al de `secrets-crypto.ts` (encryptSecret/decryptSecret),
 * salvo que aquí la versión es un parámetro:
 *   - AES-256-GCM, IV aleatorio de 96 bits por registro;
 *   - AAD = "<organization_id>|<name>|v<key_version>";
 *   - huella = HMAC con la clave maestra: al rotar se recalcula con la clave nueva.
 * Si cambia el formato en secrets-crypto.ts, hay que cambiarlo aquí. La prueba del formato
 * (key-rotation.test.ts) abre a mano con el AAD documentado. Pendiente: comparar con encryptSecret
 * cuando secrets-crypto.ts esté en el repositorio.
 *
 * El núcleo no lee el entorno: recibe las claves. `scripts/rotate-master-key.ts` las toma de
 * variables de entorno o de un fichero. Las claves nunca se devuelven ni se registran.
 */

export const MASTER_KEY_BYTES = 32;
export type MasterKey = Buffer;

/** Clave en base64 canónico de 32 bytes. Mismo criterio que secrets-crypto.ts. */
export function parseMasterKey(base64: string): MasterKey {
  const trimmed = base64.trim();
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(trimmed)) throw new Error("la clave maestra no es base64");
  const key = Buffer.from(trimmed, "base64");
  if (key.length !== MASTER_KEY_BYTES) throw new Error(`la clave maestra debe decodificar a ${MASTER_KEY_BYTES} bytes`);
  return key;
}

/** Huella HMAC-SHA256 con la clave maestra, 8 hex. Idéntica a fingerprintOf de secrets-crypto.ts. */
export function fingerprintOf(key: MasterKey, plaintext: string): string {
  return createHmac("sha256", key).update("fingerprint:v1:").update(plaintext, "utf8").digest("hex").slice(0, 8);
}

/** 32 bytes aleatorios criptográficos. */
export function generateMasterKey(random: (size: number) => Buffer = randomBytes): MasterKey {
  return random(MASTER_KEY_BYTES);
}

/** Huella para mostrar: los 4 últimos caracteres de la representación base64. Nunca la clave completa. */
export function masterKeyFingerprint(key: MasterKey): string {
  return `…${key.toString("base64").slice(-4)}`;
}

export function sameMasterKey(a: MasterKey, b: MasterKey): boolean {
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Mismo AAD que secrets-crypto.ts, con la versión como parámetro. */
export function secretAad(organizationId: string, name: string, keyVersion: number): Buffer {
  return Buffer.from(`${organizationId}|${name}|v${keyVersion}`, "utf8");
}

/** Columnas tal como se guardan (base64 en texto). */
export interface StoredSecret {
  organizationId: string;
  name: string;
  ciphertext: string;
  iv: string;
  authTag: string;
  keyVersion: number;
  fingerprint: string | null;
}

/** Cifra un valor con una versión de clave. Devuelve las columnas tal como se guardan. */
export function sealSecret(
  input: { organizationId: string; name: string; plaintext: string },
  key: MasterKey,
  keyVersion: number,
): StoredSecret {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(secretAad(input.organizationId, input.name, keyVersion));
  const ciphertext = Buffer.concat([cipher.update(input.plaintext, "utf8"), cipher.final()]);
  return {
    organizationId: input.organizationId,
    name: input.name,
    ciphertext: ciphertext.toString("base64"),
    iv: iv.toString("base64"),
    authTag: cipher.getAuthTag().toString("base64"),
    keyVersion,
    fingerprint: fingerprintOf(key, input.plaintext),
  };
}

/** Descifra una fila con el anillo de claves indexado por versión. Falla si GCM no autentica. */
export function openSecret(row: StoredSecret, keys: ReadonlyMap<number, MasterKey>): string {
  const key = keys.get(row.keyVersion);
  if (!key) throw new Error(`key_version ${row.keyVersion} sin clave en el anillo`);
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(row.iv, "base64"));
  decipher.setAAD(secretAad(row.organizationId, row.name, row.keyVersion));
  decipher.setAuthTag(Buffer.from(row.authTag, "base64"));
  return Buffer.concat([decipher.update(Buffer.from(row.ciphertext, "base64")), decipher.final()]).toString("utf8");
}

/**
 * Comprueba que la conexión ve todas las filas. `secrets` tiene FORCE ROW LEVEL SECURITY: sin
 * superusuario ni BYPASSRLS, las consultas devolverían cero filas sin error, y la rotación
 * "terminaría bien" sin cifrar nada.
 */
export async function assertSeesAllRows(db: Db): Promise<void> {
  const result = await db.execute(sql`select (rolsuper or rolbypassrls) as privileged from pg_roles where rolname = current_user`);
  const rows = (Array.isArray(result) ? result : (result as unknown as { rows: unknown[] }).rows) as Array<{ privileged: boolean }>;
  if (rows[0]?.privileged !== true) {
    throw new Error(
      "La conexión de DATABASE_URL no es superusuario ni tiene BYPASSRLS: con RLS forzada no vería todas las filas de secrets. Usa un rol de servicio.",
    );
  }
}

export interface RotationOptions {
  oldKey: MasterKey;
  newKey: MasterKey;
  fromVersion: number;
  toVersion: number;
  batchSize?: number;
  /** Se llama tras confirmar cada lote (para progreso o para simular una interrupción en pruebas). */
  afterBatch?: (progress: { batches: number; rotated: number }) => void | Promise<void>;
}

export interface RotationReport {
  total: number;
  rotated: number;
  alreadyCurrent: number;
  batches: number;
}

/**
 * Re-cifra todas las filas de `fromVersion` con `newKey` (`toVersion`), en lotes. Cada lote es una
 * transacción: si falla, ninguna fila del lote cambia. Cada fila se actualiza con un `where` que exige
 * la versión de origen, así que dos ejecuciones concurrentes no se pisan. Reanudable e idempotente:
 * las filas ya en `toVersion` no se tocan y volver a ejecutar solo procesa lo pendiente.
 */
export async function rotateMasterKey(db: Db, opts: RotationOptions): Promise<RotationReport> {
  if (!Number.isInteger(opts.fromVersion) || !Number.isInteger(opts.toVersion) || opts.toVersion <= opts.fromVersion) {
    throw new Error("toVersion debe ser un entero mayor que fromVersion");
  }
  if (sameMasterKey(opts.oldKey, opts.newKey)) {
    throw new Error("La clave nueva es igual a la anterior: genera una clave nueva");
  }
  const batchSize = opts.batchSize ?? 100;
  if (!Number.isInteger(batchSize) || batchSize < 1) throw new Error("batchSize debe ser un entero positivo");

  await assertSeesAllRows(db);

  // Antes de tocar nada: toda versión presente debe tener clave conocida. Una fila huérfana aborta.
  const present = await db.selectDistinct({ version: schema.secrets.keyVersion }).from(schema.secrets);
  const unknown = present.map((row) => row.version).filter((v) => v !== opts.fromVersion && v !== opts.toVersion);
  if (unknown.length > 0) {
    throw new Error(`Hay filas con key_version sin clave conocida (${[...new Set(unknown)].join(", ")}). No se ha modificado nada.`);
  }

  const keys = new Map<number, MasterKey>([
    [opts.fromVersion, opts.oldKey],
    [opts.toVersion, opts.newKey],
  ]);

  let rotated = 0;
  let batches = 0;
  for (;;) {
    const batch = await db
      .select()
      .from(schema.secrets)
      .where(eq(schema.secrets.keyVersion, opts.fromVersion))
      .orderBy(asc(schema.secrets.id))
      .limit(batchSize);
    if (batch.length === 0) break;

    await db.transaction(async (tx) => {
      for (const row of batch) {
        const plaintext = openSecret(row, keys);
        const sealed = sealSecret({ organizationId: row.organizationId, name: row.name, plaintext }, opts.newKey, opts.toVersion);
        const updated = await tx
          .update(schema.secrets)
          .set({
            ciphertext: sealed.ciphertext,
            iv: sealed.iv,
            authTag: sealed.authTag,
            keyVersion: sealed.keyVersion,
            fingerprint: sealed.fingerprint,
            rotatedAt: new Date(),
          })
          .where(and(eq(schema.secrets.id, row.id), eq(schema.secrets.keyVersion, opts.fromVersion)))
          .returning({ id: schema.secrets.id });
        rotated += updated.length;
      }
    });
    batches += 1;
    await opts.afterBatch?.({ batches, rotated });
  }

  const [current] = await db
    .select({ n: count() })
    .from(schema.secrets)
    .where(eq(schema.secrets.keyVersion, opts.toVersion));
  const [all] = await db.select({ n: count() }).from(schema.secrets);
  return {
    total: Number(all?.n ?? 0),
    rotated,
    alreadyCurrent: Number(current?.n ?? 0) - rotated,
    batches,
  };
}

/** Filas por `key_version`, para el modo de simulación del CLI. No descifra nada. */
export async function summarizeSecretVersions(db: Db): Promise<Array<{ version: number; n: number }>> {
  await assertSeesAllRows(db);
  const rows = await db.select({ version: schema.secrets.keyVersion }).from(schema.secrets);
  const counts = new Map<number, number>();
  for (const row of rows) counts.set(row.version, (counts.get(row.version) ?? 0) + 1);
  return [...counts.entries()].sort(([a], [b]) => a - b).map(([version, n]) => ({ version, n }));
}

export interface VerificationReport {
  total: number;
  current: number;
  pending: number;
  undecryptable: number;
  ok: boolean;
}

/**
 * Verificación previa a retirar la clave anterior: todas las filas están en `toVersion` y se
 * descifran con la clave nueva. No escribe nada.
 */
export async function verifyMasterKeyRotation(
  db: Db,
  opts: { newKey: MasterKey; toVersion: number },
): Promise<VerificationReport> {
  await assertSeesAllRows(db);
  const rows = await db.select().from(schema.secrets);
  const keys = new Map<number, MasterKey>([[opts.toVersion, opts.newKey]]);
  let current = 0;
  let pending = 0;
  let undecryptable = 0;
  for (const row of rows) {
    if (row.keyVersion !== opts.toVersion) {
      pending += 1;
      continue;
    }
    try {
      openSecret(row, keys);
      current += 1;
    } catch {
      undecryptable += 1;
    }
  }
  return {
    total: rows.length,
    current,
    pending,
    undecryptable,
    ok: pending === 0 && undecryptable === 0,
  };
}
