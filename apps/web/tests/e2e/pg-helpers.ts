import { randomUUID } from "node:crypto";
import { openPostgres, migrateDatabase, OWNER_CONTEXT_KEY, type DbClient, type LiveContainer } from "@agency/db";
import { ORG_CARPINTERIA } from "@agency/mock";
import { WHATSAPP_SECRET_NAMES } from "../../src/lib/webhooks/whatsapp";

/*
 * Ayudas para las pruebas de web contra Postgres real (*.spec.ts con `pgTest`).
 * - DATABASE_URL apunta al servidor (docker-compose local o Neon). Sin ella, estas pruebas se saltan.
 * - Cada prueba trabaja en una base temporal propia, creada en el mismo servidor, migrada desde cero
 *   y borrada al final. La base de desarrollo no se toca. La URL nunca se escribe en un fichero.
 */

export const PG_URL: string | undefined = process.env.DATABASE_URL?.trim() || undefined;

export interface WebPgDatabase {
  client: DbClient;
  url: string;
  dispose(): Promise<void>;
}

/** Crea una base temporal migrada desde cero en el servidor de DATABASE_URL. */
export async function createWebPgDatabase(): Promise<WebPgDatabase> {
  if (!PG_URL) throw new Error("createWebPgDatabase: falta DATABASE_URL");
  const name = `agency_web_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
  const admin = openPostgres(PG_URL, { max: 1 });
  await admin.db.execute(`create database "${name}"`);
  const target = new URL(PG_URL);
  target.pathname = `/${name}`;
  const url = target.toString();
  const client = openPostgres(url, { max: 10 });
  try {
    await migrateDatabase(client);
  } catch (error) {
    await client.close();
    await admin.db.execute(`drop database if exists "${name}" with (force)`);
    await admin.close();
    throw error;
  }
  return {
    client,
    url,
    dispose: async () => {
      await client.close();
      await admin.db.execute(`drop database if exists "${name}" with (force)`);
      await admin.close();
    },
  };
}

/**
 * Instancia con la configuración que deja /canales: propietario, canal de los fixtures y las credenciales
 * del webhook cifradas en la tabla `secrets` (la clave maestra es de prueba y se genera en cada ejecución).
 */
export async function seedWhatsappConfig(c: LiveContainer, values: { appSecret: string; verifyToken: string }): Promise<void> {
  await c.instance.setSetting(OWNER_CONTEXT_KEY, { organizationId: ORG_CARPINTERIA.id, membershipId: crypto.randomUUID() }, null);
  const admin = c.secretsAdmin;
  if (!admin) throw new Error("seedWhatsappConfig: el contenedor no tiene clave maestra");
  await admin.put({ organizationId: ORG_CARPINTERIA.id, name: WHATSAPP_SECRET_NAMES.appSecret }, values.appSecret, { membershipId: null });
  await admin.put({ organizationId: ORG_CARPINTERIA.id, name: WHATSAPP_SECRET_NAMES.verifyToken }, values.verifyToken, { membershipId: null });
}
