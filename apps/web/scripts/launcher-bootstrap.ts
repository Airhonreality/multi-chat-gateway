/**
 * Instalación no interactiva para el lanzador (scripts/launcher/multichatgateway.sh). Sin HTTP.
 *
 * Uso (desde apps/web, con PGLITE_DATA_DIR y ENCRYPTION_MASTER_KEY en el entorno):
 *   pnpm exec tsx scripts/launcher-bootstrap.ts status    Imprime: pending | owner_created | completed
 *   pnpm exec tsx scripts/launcher-bootstrap.ts owner     Lee de stdin: correo (línea 1) y contraseña (línea 2).
 *                                                         Crea el propietario y completa la instalación.
 *   pnpm exec tsx scripts/launcher-bootstrap.ts finish    Completa una instalación en owner_created.
 *
 * Códigos de salida: 0 correcto, 3 dato no válido (mensaje en stderr, sin valores), 4 ya hay propietario,
 * 1 error. Nunca imprime correos, contraseñas ni claves. Las reglas son las mismas que la app
 * (apps/web/src/app/setup/service.ts): correo con z.email() y contraseña de 12 a 256 caracteres.
 * Cierra la instalación igual que el flujo de /setup, sin propietario por defecto: la contraseña la pone el usuario.
 */
import { createLiveContainer, parseMasterKey, type LiveContainer } from "@agency/db";
import { hashPassword } from "better-auth/crypto";
import { z } from "zod";

const OWNER_ORG_NAME = "Agencia (local)";
const INSTANCE_SETTING_KEY = "instance";
const OWNER_NAME = "Propietario";

const EmailInput = z.email("Escribe un correo válido.").max(254);
const PasswordInput = z.string().min(12, "La contraseña tiene al menos 12 caracteres.").max(256);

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

async function leerStdin(): Promise<string> {
  process.stdin.setEncoding("utf8");
  let data = "";
  for await (const chunk of process.stdin) data += chunk;
  return data;
}

async function abrir(): Promise<LiveContainer> {
  const dir = process.env.PGLITE_DATA_DIR?.trim();
  if (!dir) fail(1, "Falta PGLITE_DATA_DIR.");
  // Siempre PGlite: el lanzador no usa Postgres. createLiveContainer aplica las migraciones pendientes.
  return createLiveContainer({ pglite: dir, masterKey: parseMasterKey(process.env.ENCRYPTION_MASTER_KEY) });
}

/** Completa la instalación: datos de la instancia y cierre (mismo efecto que runtime.ts, sin valores por defecto de acceso). */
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

    if (command === "owner") {
      if (installation.status !== "pending") fail(4, "La instalación ya tiene propietario.");
      const [rawEmail = "", rawPassword = ""] = (await leerStdin()).replace(/\r/g, "").split("\n");
      const email = EmailInput.safeParse(rawEmail.trim().toLowerCase());
      if (!email.success) fail(3, email.error.issues[0]?.message ?? "Correo no válido.");
      const password = PasswordInput.safeParse(rawPassword);
      if (!password.success) fail(3, password.error.issues[0]?.message ?? "Contraseña no válida.");

      const timezone = zonaHoraria();
      const owner = await container.instance.createOwner({
        organizationName: OWNER_ORG_NAME,
        timezone,
        email: email.data,
        name: OWNER_NAME,
        passwordHash: await hashPassword(password.data),
      });
      await completar(container, owner.organizationId, owner.membershipId, timezone);
      process.stdout.write("completed\n");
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

    fail(1, "Comando desconocido. Usa: status, owner o finish.");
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
