import { and, desc, eq, isNull, sql } from "drizzle-orm";
import type { SecretMeta, SecretsAdminPort, SecretsPort } from "@agency/core";
import { type Db, withTenant } from "./connection";
import { decryptSecret, encryptSecret } from "./secrets-crypto";
import * as schema from "./schema";
import { auditEntry, insertAuditInTx } from "./instance-repo";

/**
 * SecretsPort real (docs/06, sección 4): secretos de nivel 1 cifrados con AES-256-GCM en la tabla
 * `secrets`, con la clave maestra recibida por parámetro. Implementa la lectura (`get`, solo para
 * infraestructura) y la administración (`put`, `meta`, `revoke`), que no devuelve valores.
 *
 * Toda operación va en `withTenant`: RLS aplica a la tabla `secrets`.
 */
export class DrizzleSecretsPort implements SecretsPort, SecretsAdminPort {
  constructor(
    private readonly db: Db,
    private readonly masterKey: Buffer,
  ) {
    if (masterKey.length !== 32) throw new Error("DrizzleSecretsPort: la clave maestra debe tener 32 bytes");
  }

  /** Valor en claro. Solo para el código de infraestructura; nunca se devuelve a la UI ni se registra. */
  async get(ref: { organizationId: string; name: string }): Promise<string> {
    return withTenant(this.db, ref.organizationId, async (tx) => {
      const [row] = await tx
        .select()
        .from(schema.secrets)
        .where(and(eq(schema.secrets.name, ref.name), isNull(schema.secrets.revokedAt)))
        .orderBy(desc(schema.secrets.createdAt))
        .limit(1);
      if (!row) throw new Error(`Secreto no configurado: ${ref.name}`);
      return decryptSecret(this.masterKey, {
        organizationId: ref.organizationId,
        name: ref.name,
        ciphertext: Buffer.from(row.ciphertext, "base64"),
        iv: Buffer.from(row.iv, "base64"),
        authTag: Buffer.from(row.authTag, "base64"),
        keyVersion: row.keyVersion,
      });
    });
  }

  async put(
    ref: { organizationId: string; name: string },
    plaintext: string,
    actor: { membershipId: string | null },
  ): Promise<{ replaced: boolean; fingerprint: string; keyVersion: number }> {
    const sealed = encryptSecret(this.masterKey, { organizationId: ref.organizationId, name: ref.name, plaintext });
    return withTenant(this.db, ref.organizationId, async (tx) => {
      const revoked = await tx
        .update(schema.secrets)
        .set({ revokedAt: sql`now()` })
        .where(and(eq(schema.secrets.name, ref.name), isNull(schema.secrets.revokedAt)))
        .returning({ id: schema.secrets.id });
      await tx.insert(schema.secrets).values({
        organizationId: ref.organizationId,
        name: ref.name,
        ownerType: "platform",
        ownerId: null,
        ciphertext: sealed.ciphertext.toString("base64"),
        iv: sealed.iv.toString("base64"),
        authTag: sealed.authTag.toString("base64"),
        keyVersion: sealed.keyVersion,
        fingerprint: sealed.fingerprint,
      });
      // El evento de auditoría lleva nombre y huella, nunca el valor.
      await insertAuditInTx(
        tx,
        auditEntry({
          organizationId: ref.organizationId,
          membershipId: actor.membershipId,
          action: revoked.length > 0 ? "secret.rotated" : "secret.created",
          entityType: "secret",
          after: { name: ref.name, keyVersion: sealed.keyVersion, fingerprint: sealed.fingerprint },
        }),
      );
      return { replaced: revoked.length > 0, fingerprint: sealed.fingerprint, keyVersion: sealed.keyVersion };
    });
  }

  async meta(ref: { organizationId: string; name: string }): Promise<SecretMeta | null> {
    return withTenant(this.db, ref.organizationId, async (tx) => {
      const [row] = await tx
        .select({
          name: schema.secrets.name,
          keyVersion: schema.secrets.keyVersion,
          fingerprint: schema.secrets.fingerprint,
          createdAt: schema.secrets.createdAt,
        })
        .from(schema.secrets)
        .where(and(eq(schema.secrets.name, ref.name), isNull(schema.secrets.revokedAt)))
        .limit(1);
      return row ?? null;
    });
  }

  async revoke(ref: { organizationId: string; name: string }): Promise<boolean> {
    return withTenant(this.db, ref.organizationId, async (tx) => {
      const rows = await tx
        .update(schema.secrets)
        .set({ revokedAt: sql`now()` })
        .where(and(eq(schema.secrets.name, ref.name), isNull(schema.secrets.revokedAt)))
        .returning({ id: schema.secrets.id });
      return rows.length > 0;
    });
  }
}
