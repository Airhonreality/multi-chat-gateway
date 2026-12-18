/*
 * Crea o confirma la organización de desarrollo: la identidad (organizationId) que el gateway lleva en
 * gateway.json. Idempotente: si ya existe, no cambia nada y lo dice. Lógica en apps/web/src/lib/dev-org.ts.
 *
 * Uso (con la app y el gateway parados: PGlite es de un solo proceso):
 *   pnpm dev-org:ensure [--base <ruta PGlite>] [--organizacion <uuid>] [--nombre <texto>] [--zona <IANA>]
 *                       [--gateway-data <dir>]
 *
 * Base: --base, o PGLITE_DATA_DIR, o DATABASE_URL (Postgres). Obligatorio ENCRYPTION_MASTER_KEY (como el resto
 * de scripts de base; este script no escribe secretos).
 * Id de la organización: --organizacion, o el organizationId de gateway.json (en --gateway-data o GATEWAY_DATA_DIR,
 * por defecto apps/gateway-baileys/data).
 * Nombre por defecto: "HG", la organización de desarrollo de este equipo. Si ya existe una organización con ese
 * nombre exacto (y no con el id de gateway.json), se reutiliza y el script avisa. Zona por defecto: la del equipo.
 *
 * Propietario (solo hace falta si la organización no existe):
 *   MCG_DEV_OWNER_EMAIL     Correo del propietario (obligatorio para crear).
 *   MCG_DEV_OWNER_NAME      Nombre del propietario (por defecto "Propietario local").
 *   MCG_DEV_OWNER_PASSWORD  Contraseña opcional. Sin ella, la cuenta queda sin contraseña y se fija con
 *                           scripts/launcher/cuentas.sh contrasena <correo> (pedida por terminal, app parada).
 *
 * No imprime correos, contraseñas ni claves. Códigos de salida: 0 correcto, 1 error.
 */
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { createLiveContainer, parseMasterKey } from "@agency/db";
import { readStoredConfig } from "../../gateway-baileys/src/pairing";
import { asegurarOrganizacionDesarrollo, type PropietarioDesarrollo } from "../src/lib/dev-org";

const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const NOMBRE_POR_DEFECTO = "HG";
const PROPIETARIO_POR_DEFECTO = "Propietario local";

function argumento(nombre: string): string | undefined {
  const i = process.argv.indexOf(nombre);
  const valor = i >= 0 ? process.argv[i + 1]?.trim() : undefined;
  return valor ? valor : undefined;
}

function zonaDelEquipo(): string {
  const detectada = Intl.DateTimeFormat().resolvedOptions().timeZone;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: detectada });
    return detectada;
  } catch {
    return "UTC";
  }
}

/** Identidad del gateway: el id de gateway.json, o null si el fichero no existe. Nunca imprime el secreto. */
function organizacionDeGateway(dataDir: string): { organizationId: string; gatewayId: string } | null {
  const guardada = readStoredConfig(dataDir);
  return guardada ? { organizationId: guardada.organizationId, gatewayId: guardada.gatewayId } : null;
}

function propietarioDesdeEntorno(): PropietarioDesarrollo | undefined {
  const email = process.env.MCG_DEV_OWNER_EMAIL?.trim();
  if (!email) return undefined;
  const password = process.env.MCG_DEV_OWNER_PASSWORD;
  return {
    email,
    name: process.env.MCG_DEV_OWNER_NAME?.trim() || PROPIETARIO_POR_DEFECTO,
    password: password && password.length > 0 ? password : null,
  };
}

async function main(): Promise<void> {
  const masterKeyB64 = process.env.ENCRYPTION_MASTER_KEY;
  if (!masterKeyB64) throw new Error("ENCRYPTION_MASTER_KEY es obligatoria");

  const basePglite = argumento("--base") ?? process.env.PGLITE_DATA_DIR?.trim();
  const databaseUrl = process.env.DATABASE_URL?.trim();
  // Con PGLITE_DATA_DIR y DATABASE_URL a la vez gana la ruta de PGlite (la misma prioridad que el lanzador).
  if (!basePglite && !databaseUrl) throw new Error("Indica la base: --base <ruta PGlite>, PGLITE_DATA_DIR o DATABASE_URL");

  const dataDirGateway = argumento("--gateway-data") ?? process.env.GATEWAY_DATA_DIR?.trim() ?? path.join(raiz, "apps/gateway-baileys/data");
  const identidad = organizacionDeGateway(dataDirGateway);
  const organizationId = argumento("--organizacion") ?? identidad?.organizationId;
  if (!organizationId) throw new Error(`Indica --organizacion <uuid>: no hay gateway.json en ${dataDirGateway}`);
  const nombre = argumento("--nombre") ?? NOMBRE_POR_DEFECTO;
  const zona = argumento("--zona") ?? zonaDelEquipo();

  const container = await createLiveContainer({
    ...(basePglite ? { pglite: basePglite } : { databaseUrl: databaseUrl! }),
    masterKey: parseMasterKey(masterKeyB64),
    realMode: true,
  });
  try {
    const resultado = await asegurarOrganizacionDesarrollo(container, {
      organizationId,
      name: nombre,
      timezone: zona,
      owner: propietarioDesdeEntorno(),
    });
    if (!resultado.ok) throw new Error(resultado.error);

    const verbo = { creada: "creada", sin_cambios: "ya existía (sin cambios)", completada: "ya existía; instalación completada" }[resultado.accion];
    console.log(`Organización de desarrollo ${verbo}: id ${resultado.organizationId}, nombre "${resultado.nombre}"`);
    console.log(`organizaciones: antes ${resultado.antes.organizaciones}, después ${resultado.despues.organizaciones}`);
    console.log(`miembros: antes ${resultado.antes.miembros}, después ${resultado.despues.miembros}`);
    console.log(JSON.stringify({
      accion: resultado.accion,
      organizationId: resultado.organizationId,
      nombre: resultado.nombre,
      coincideConIdentidad: resultado.coincideConIdentidad,
      organizaciones: { antes: resultado.antes.organizaciones, despues: resultado.despues.organizaciones },
      miembros: { antes: resultado.antes.miembros, despues: resultado.despues.miembros },
      propietarioSinContrasena: resultado.propietarioSinContrasena,
    }));
    if (resultado.despues.miembros === 0) {
      console.warn("AVISO: la organización no tiene miembros; ninguna cuenta puede entrar. Define MCG_DEV_OWNER_EMAIL y vuelve a ejecutar.");
    }
    if (resultado.propietarioSinContrasena) {
      console.log("Propietario sin contraseña: fíjala con scripts/launcher/cuentas.sh contrasena <correo> (app parada, por terminal).");
    }
    if (!resultado.coincideConIdentidad) {
      console.warn(
        `AVISO: la organización reutilizada (${resultado.organizationId}) no es la identidad del gateway (${identidad?.organizationId ?? organizationId}); ` +
          "los eventos del gateway se rechazan (403) hasta alinear gateway.json con esta organización.",
      );
    }
  } finally {
    await container.close();
  }
}

main().catch((error: unknown) => {
  console.error("organización de desarrollo: error:", error instanceof Error ? error.message : String(error));
  process.exit(1);
});
