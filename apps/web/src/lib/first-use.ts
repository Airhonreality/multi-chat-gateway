import { hashPassword } from "better-auth/crypto";
import { InstallationStateError, type InstallationStatus, type InstanceRepository } from "@agency/db";
import { z } from "zod";
import { getRuntime } from "@/lib/runtime";
import { INSTANCE_SETTING_KEY } from "@/app/setup/service";

/**
 * Primer uso (sin organización). Es la única comprobación de este estado: la raíz (/), /acceso y
 * /registro la usan, y la creación de la primera organización (crearPrimeraOrganizacion) la reutiliza.
 *
 * La base no tiene ninguna organización mientras la instalación sigue en `pending`: solo el paso de
 * creación de la primera organización la saca de ese estado (createOwner, en una transacción que exige
 * `pending`). Por eso `pending` equivale a "todavía no existe ninguna organización".
 */
export type EstadoPrimerUso = "sin_organizacion" | "con_organizacion" | "no_live";

/** Motivo de la URL de /acceso cuando /registro se cierra porque ya hay una organización. */
export const MOTIVO_ORGANIZACION_EXISTENTE = "organizacion-existente";

/** Decisión pura a partir del estado de la instalación (sin fila todavía cuenta como sin organización). */
export function primerUsoDesde(status: InstallationStatus | null | undefined): "sin_organizacion" | "con_organizacion" {
  return !status || status === "pending" ? "sin_organizacion" : "con_organizacion";
}

/** Lee el estado en la base de la instancia. En mock no hay primer uso: el modo mock es solo de demostración. */
export async function primerUso(): Promise<EstadoPrimerUso> {
  const runtime = await getRuntime();
  if (runtime.mode !== "live") return "no_live";
  return primerUsoDesde((await runtime.container.instance.getInstallation())?.status);
}

/** Destino de la raíz y de las rutas de acceso: sin organización, el formulario de primer uso. */
export function destinoSinOrganizacion(estado: EstadoPrimerUso): string | null {
  return estado === "sin_organizacion" ? "/registro" : null;
}

/** Destino de /registro: con organización se cierra y se manda a /acceso con un aviso claro. */
export function destinoRegistro(estado: EstadoPrimerUso): string | null {
  if (estado === "no_live") return "/acceso";
  if (estado === "con_organizacion") return `/acceso?motivo=${MOTIVO_ORGANIZACION_EXISTENTE}`;
  return null;
}

/** Datos del formulario de primer uso. Mismas reglas en el servidor que en el formulario. */
export const RegistroPrimerUsoInput = z.object({
  organizationName: z.string().trim().min(2, "El nombre de la organización debe tener al menos 2 caracteres.").max(120),
  name: z.string().trim().min(2, "El nombre debe tener al menos 2 caracteres.").max(80),
  email: z.email("Escribe un correo válido.").max(254),
  password: z.string().min(12, "La contraseña debe tener al menos 12 caracteres.").max(256),
});
export type RegistroPrimerUsoData = z.infer<typeof RegistroPrimerUsoInput>;

export type ResultadoPrimeraOrganizacion = { ok: true; organizationId: string } | { ok: false; code: "ya_existe" };

/**
 * Crea la primera organización, su primer usuario (propietario) y cierra la instalación. Una sola
 * transacción en createOwner: si ya existe una organización, no escribe nada y responde `ya_existe`.
 */
export async function crearPrimeraOrganizacion(
  instance: InstanceRepository,
  input: RegistroPrimerUsoData,
): Promise<ResultadoPrimeraOrganizacion> {
  const installation = await instance.getInstallation();
  if (primerUsoDesde(installation?.status) !== "sin_organizacion") return { ok: false, code: "ya_existe" };
  try {
    const owner = await instance.createOwner({
      organizationName: input.organizationName,
      timezone: "UTC",
      email: input.email.toLowerCase(),
      name: input.name,
      passwordHash: await hashPassword(input.password),
    });
    await instance.setSetting(
      INSTANCE_SETTING_KEY,
      { instanceName: input.organizationName, agencyName: input.organizationName, timezone: "UTC", language: "es" },
      owner.membershipId,
    );
    await instance.completeInstallation(owner.organizationId, owner.membershipId);
    return { ok: true, organizationId: owner.organizationId };
  } catch (error) {
    if (error instanceof InstallationStateError) return { ok: false, code: "ya_existe" };
    throw error;
  }
}
