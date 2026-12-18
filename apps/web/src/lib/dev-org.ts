import { hashPassword } from "better-auth/crypto";
import { InstallationStateError, memberships, organizations, type LiveContainer } from "@agency/db";

/*
 * Organización de desarrollo: la que el gateway lleva en su identidad (gateway.json, organizationId).
 * El webhook verifica la firma con el secreto guardado bajo esa organización, y los eventos entrantes
 * se rechazan si no coincide, así que el id es fijo. Tras borrar la base, esa organización no existe y
 * nada la recrea: este módulo la crea con las mismas reglas que el primer uso de la app
 * (apps/web/src/lib/first-use.ts, crearPrimeraOrganizacion): createOwner, ajuste `instance` y cierre
 * de la instalación. Solo difiere en que el id se elige y en que la contraseña puede quedar sin fijar.
 *
 * Idempotente: si ya existe una organización con ese id (o, si no, con ese nombre exacto), la reutiliza y no
 * escribe nada (salvo completar una instalación que quedó a medias en `owner_created`). Si la coincidencia es
 * solo por nombre, se marca `coincideConIdentidad: false`: el gateway seguirá rechazado hasta alinear su
 * identidad. Si la base tiene otra organización que no coincide ni por id ni por nombre, no crea una segunda:
 * la instalación admite una sola.
 *
 * No importa `@/lib/runtime` para poder ejecutarse desde un script con tsx (ver apps/web/scripts/ensure-dev-org.ts).
 * No registra ni devuelve correos, contraseñas ni hashes.
 */

/** Mismo valor que INSTANCE_SETTING_KEY de apps/web/src/app/setup/service.ts (no se importa para no arrastrar la capa de setup). */
const INSTANCE_SETTING_KEY = "instance";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Mismas reglas de longitud que RegistroPrimerUsoInput (first-use.ts). */
const NOMBRE_MIN = 2;
const NOMBRE_ORG_MAX = 120;
const NOMBRE_PROPIETARIO_MAX = 80;
const CONTRASENA_MIN = 12;
const CONTRASENA_MAX = 256;

export interface ConteosDesarrollo {
  organizaciones: number;
  miembros: number;
}

export interface PropietarioDesarrollo {
  email: string;
  name: string;
  /** Null: la cuenta se crea sin contraseña y se fija después con scripts/launcher/cuentas.sh contrasena. */
  password: string | null;
}

export interface EntradaOrganizacionDesarrollo {
  organizationId: string;
  name: string;
  timezone: string;
  /** Obligatorio solo si la organización todavía no existe. */
  owner?: PropietarioDesarrollo;
}

export type ResultadoOrganizacionDesarrollo =
  | {
      ok: true;
      accion: "creada" | "sin_cambios" | "completada";
      organizationId: string;
      nombre: string;
      antes: ConteosDesarrollo;
      despues: ConteosDesarrollo;
      /** false si la organización se reutilizó por nombre y su id no es la identidad del gateway (gateway.json). */
      coincideConIdentidad: boolean;
      /** Solo en `creada`: true si el propietario quedó sin contraseña. En los demás casos, null. */
      propietarioSinContrasena: boolean | null;
    }
  | { ok: false; error: string };

/** Contenedor mínimo que necesita el módulo (el que devuelve createLiveContainer). */
export type ContenedorDesarrollo = Pick<LiveContainer, "client" | "instance">;

function fallo(error: string): ResultadoOrganizacionDesarrollo {
  return { ok: false, error };
}

export async function contarDesarrollo(c: ContenedorDesarrollo): Promise<ConteosDesarrollo> {
  const orgs = await c.client.db.select({ id: organizations.id }).from(organizations);
  const miembros = await c.client.db.select({ id: memberships.id }).from(memberships);
  return { organizaciones: orgs.length, miembros: miembros.length };
}

function validarPropietario(owner: PropietarioDesarrollo): string | null {
  const email = owner.email.trim();
  if (!email.includes("@") || email.length > 254) return "El correo del propietario no es válido.";
  const nombre = owner.name.trim();
  if (nombre.length < NOMBRE_MIN || nombre.length > NOMBRE_PROPIETARIO_MAX) {
    return `El nombre del propietario debe tener entre ${NOMBRE_MIN} y ${NOMBRE_PROPIETARIO_MAX} caracteres.`;
  }
  if (owner.password !== null && (owner.password.length < CONTRASENA_MIN || owner.password.length > CONTRASENA_MAX)) {
    return `La contraseña del propietario debe tener entre ${CONTRASENA_MIN} y ${CONTRASENA_MAX} caracteres (o no definirse).`;
  }
  return null;
}

/**
 * Deja la organización de desarrollo en la base, con su propietario, o confirma que ya está.
 * Nunca escribe si la validación falla.
 */
export async function asegurarOrganizacionDesarrollo(
  c: ContenedorDesarrollo,
  input: EntradaOrganizacionDesarrollo,
): Promise<ResultadoOrganizacionDesarrollo> {
  if (!UUID_RE.test(input.organizationId)) return fallo("El id de la organización no es un UUID válido.");
  const nombre = input.name.trim();
  if (nombre.length < NOMBRE_MIN || nombre.length > NOMBRE_ORG_MAX) {
    return fallo(`El nombre de la organización debe tener entre ${NOMBRE_MIN} y ${NOMBRE_ORG_MAX} caracteres.`);
  }

  const antes = await contarDesarrollo(c);
  // Reutiliza la organización por id (identidad del gateway) o, si no hay ninguna con ese id, por nombre exacto.
  const todas = await c.client.db.select({ id: organizations.id, name: organizations.name }).from(organizations);
  const coincidencia = todas.find((o) => o.id === input.organizationId) ?? todas.find((o) => o.name === nombre);
  if (coincidencia) {
    let accion: "sin_cambios" | "completada" = "sin_cambios";
    const instalacion = await c.instance.getInstallation();
    if (instalacion?.status === "owner_created") {
      // Una ejecución anterior se interrumpió tras crear el propietario: se cierra la instalación.
      const ctx = await c.instance.ownerContext();
      await c.instance.completeInstallation(coincidencia.id, ctx?.membershipId ?? null);
      accion = "completada";
    }
    return {
      ok: true,
      accion,
      organizationId: coincidencia.id,
      nombre: coincidencia.name,
      coincideConIdentidad: coincidencia.id === input.organizationId,
      antes,
      despues: accion === "completada" ? await contarDesarrollo(c) : antes,
      propietarioSinContrasena: null,
    };
  }

  if (antes.organizaciones > 0) {
    return fallo(
      `La base ya tiene ${antes.organizaciones} organización(es) y ninguna tiene el id ${input.organizationId} ni el nombre "${nombre}". ` +
        "La instalación admite una sola organización; no se ha creado nada.",
    );
  }
  if (!input.owner) {
    return fallo("Falta el propietario (correo y nombre) para crear la organización de desarrollo. No se ha escrito nada.");
  }
  const errorPropietario = validarPropietario(input.owner);
  if (errorPropietario) return fallo(`${errorPropietario} No se ha escrito nada.`);

  const previa = await c.instance.getInstallation();
  if (previa && previa.status !== "pending") {
    return fallo("La instalación ya figura como configurada pero no hay ninguna organización. No se ha escrito nada; revisa la base.");
  }
  await c.instance.ensureInstallation(1);

  const passwordHash = input.owner.password === null ? null : await hashPassword(input.owner.password);
  try {
    const owner = await c.instance.createOwner({
      organizationId: input.organizationId,
      organizationName: nombre,
      timezone: input.timezone,
      email: input.owner.email.trim().toLowerCase(),
      name: input.owner.name.trim(),
      passwordHash,
    });
    await c.instance.setSetting(
      INSTANCE_SETTING_KEY,
      { instanceName: nombre, agencyName: nombre, timezone: input.timezone, language: "es" },
      owner.membershipId,
    );
    await c.instance.completeInstallation(owner.organizationId, owner.membershipId);
  } catch (error) {
    if (error instanceof InstallationStateError) return fallo("La instalación ya tiene propietario. No se ha creado nada.");
    throw error;
  }

  return {
    ok: true,
    accion: "creada",
    organizationId: input.organizationId,
    nombre,
    coincideConIdentidad: true,
    antes,
    despues: await contarDesarrollo(c),
    propietarioSinContrasena: passwordHash === null,
  };
}
