/**
 * Preparación técnica para el lanzador (scripts/launcher/multichatgateway.sh). Sin HTTP y sin datos
 * personales: el primer usuario y la primera organización los crea la app en el navegador (/registro).
 *
 * Uso (desde apps/web, con PGLITE_DATA_DIR y ENCRYPTION_MASTER_KEY en el entorno):
 *   pnpm exec tsx scripts/launcher-bootstrap.ts status    Imprime: pending | owner_created | completed
 *                                                         (pending = todavía sin organización: primer uso en el navegador).
 *   pnpm exec tsx scripts/launcher-bootstrap.ts finish    Completa una instalación en owner_created (versiones
 *                                                         anteriores del asistente). No pide datos.
 *
 * Códigos de salida: 0 correcto, 1 error. Nunca imprime correos, contraseñas ni claves.
 */
import { createLiveContainer, parseMasterKey, type LiveContainer } from "@agency/db";

const OWNER_ORG_NAME = "Agencia (local)";
const INSTANCE_SETTING_KEY = "instance";

class BootstrapExit extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message);
  }
}

function fail(code: number, message: string): never {
  throw new BootstrapExit(code, message);
}

function zonaHoraria(): string {
  const detected = Intl.DateTimeFormat().resolvedOptions().timeZone;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: detected });
    return detected;
  } catch {
    return "UTC";
  }
}

async function abrir(): Promise<LiveContainer> {
  const dir = process.env.PGLITE_DATA_DIR?.trim();
  if (!dir) fail(1, "Falta PGLITE_DATA_DIR.");
  // Siempre PGlite: el lanzador no usa Postgres. createLiveContainer aplica las migraciones pendientes.
  return createLiveContainer({ pglite: dir, masterKey: parseMasterKey(process.env.ENCRYPTION_MASTER_KEY) });
}

/** Completa una instalación que ya tiene propietario (owner_created): datos de la instancia y cierre. */
async function completar(container: LiveContainer, organizationId: string, membershipId: string, timezone: string): Promise<void> {
  await container.instance.updateOrganization(organizationId, { name: OWNER_ORG_NAME, timezone }, membershipId);
  await container.instance.setSetting(
    INSTANCE_SETTING_KEY,
    { instanceName: "Agencia local", agencyName: OWNER_ORG_NAME, timezone, language: "es" },
    membershipId,
  );
  await container.instance.completeInstallation(organizationId, membershipId);
}

async function main(): Promise<void> {
  const command = process.argv[2];
  const container = await abrir();
  try {
    await container.instance.ensureInstallation(1);
    const installation = await container.instance.getInstallation();
    if (!installation) fail(1, "No se pudo leer el estado de la instalación.");

    if (command === "status") {
      process.stdout.write(`${installation.status}\n`);
      return;
    }

    if (command === "finish") {
      if (installation.status === "completed") {
        process.stdout.write("completed\n");
        return;
      }
      if (installation.status !== "owner_created") fail(1, "La instalación no está lista para cerrarse.");
      const ctx = await container.instance.ownerContext();
      if (!ctx) fail(1, "No se encuentra el propietario de la instalación.");
      await completar(container, ctx.organizationId, ctx.membershipId, zonaHoraria());
      process.stdout.write("completed\n");
      return;
    }

    fail(1, "Comando desconocido. Usa: status o finish.");
  } finally {
    await container.close();
  }
}

main().catch((error: unknown) => {
  if (error instanceof BootstrapExit) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = error.code;
    return;
  }
  // Sin volcar el error completo: puede contener rutas o fragmentos de configuración.
  process.stderr.write(`Error en la instalación (${error instanceof Error ? error.name : "desconocido"}).\n`);
  process.exitCode = 1;
});
