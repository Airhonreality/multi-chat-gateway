import { z } from "zod";
import { err, ok, type Result } from "../ports";

/*
 * Personas de la instancia (D-02, CG-02). Solo el propietario invita y restablece desde Ajustes; esa
 * comprobación es de la aplicación (decideAccess con `people:manage`). Aquí no hay correo: la app
 * genera una contraseña temporal que se muestra una sola vez, y el operador debe cambiarla antes de
 * entrar a la bandeja (`mustChangePassword` en la identidad).
 *
 * Un operador tiene un único rol: `agent` en la base, `operador` en la aplicación. Las invitaciones
 * nunca crean propietarios.
 *
 * El hash de contraseña y la generación de la temporal se inyectan (en apps/web, hashPassword de
 * better-auth/crypto). Así el caso de uso es puro y se prueba con un repositorio en memoria.
 */

/** Rol de membresía de un operador (valor de `membership_role`). */
export const OPERATOR_MEMBERSHIP_ROLE = "agent";

/** Longitud mínima de contraseña: la misma que el registro del primer uso. */
export const MIN_PASSWORD_LENGTH = 12;

export interface PersonRecord {
  membershipId: string;
  userId: string;
  name: string;
  email: string;
  /** Valor de `membership_role`: `owner` o `agent`. */
  role: string;
  status: string;
  mustChangePassword: boolean;
}

export interface PeopleDirectory {
  listMembers(organizationId: string): Promise<PersonRecord[]>;
  findMember(organizationId: string, membershipId: string): Promise<PersonRecord | null>;
  /** Crea usuario, credencial (con `mustChangePassword`) y membresía operador. Null si el correo ya existe. */
  createOperator(input: {
    organizationId: string;
    name: string;
    email: string;
    passwordHash: string;
    actorMembershipId: string;
  }): Promise<{ userId: string; membershipId: string } | null>;
  /** Sustituye la credencial, vuelve a marcar el cambio obligatorio y cierra las sesiones del usuario. */
  resetPassword(input: {
    organizationId: string;
    membershipId: string;
    userId: string;
    passwordHash: string;
    actorMembershipId: string;
  }): Promise<void>;
  /** Credencial y marca de cambio obligatorio de un usuario, o null si no existe. */
  credentialOf(userId: string): Promise<{ passwordHash: string | null; mustChangePassword: boolean } | null>;
  /** Sustituye la credencial y borra la marca de cambio obligatorio. */
  completePasswordChange(userId: string, passwordHash: string): Promise<void>;
}

export interface PersonDeps {
  directory: PeopleDirectory;
  hashPassword: (password: string) => Promise<string>;
  /** Contraseña temporal nueva (la app la muestra una sola vez). Debe cumplir MIN_PASSWORD_LENGTH. */
  generateTemporaryPassword: () => string;
}

export interface ChangePasswordDeps {
  directory: PeopleDirectory;
  hashPassword: (password: string) => Promise<string>;
  verifyPassword: (input: { hash: string; password: string }) => Promise<boolean>;
}

export type PersonErrorCode =
  | "INVALID_INPUT"
  | "EMAIL_TAKEN"
  | "NOT_FOUND"
  | "NOT_OPERATOR"
  | "NOT_PENDING"
  | "INVALID_CURRENT_PASSWORD"
  | "WEAK_PASSWORD";

export interface PersonError {
  code: PersonErrorCode;
  message: string;
}

export interface TemporaryPasswordIssued {
  membershipId: string;
  userId: string;
  name: string;
  email: string;
  /** Se muestra una sola vez. No se guarda en claro en ningún sitio. */
  temporaryPassword: string;
}

const InviteInput = z.object({
  organizationId: z.uuid(),
  actorMembershipId: z.uuid(),
  name: z.string().trim().min(2, "El nombre debe tener al menos 2 caracteres.").max(80),
  email: z.email("Escribe un correo válido.").max(254),
});
export type InviteOperatorInput = z.input<typeof InviteInput>;

const ResetInput = z.object({
  organizationId: z.uuid(),
  actorMembershipId: z.uuid(),
  membershipId: z.uuid(),
});
export type ResetOperatorPasswordInput = z.input<typeof ResetInput>;

/** Invita a un operador: crea usuario y membresía operador, y devuelve la contraseña temporal una vez. */
export async function inviteOperator(
  raw: InviteOperatorInput,
  deps: PersonDeps,
): Promise<Result<TemporaryPasswordIssued, PersonError>> {
  const parsed = InviteInput.safeParse(raw);
  if (!parsed.success) {
    return err({ code: "INVALID_INPUT", message: parsed.error.issues[0]?.message ?? "Datos no válidos." });
  }
  const email = parsed.data.email.trim().toLowerCase();
  const name = parsed.data.name;
  const temporaryPassword = deps.generateTemporaryPassword();
  if (temporaryPassword.length < MIN_PASSWORD_LENGTH) {
    return err({ code: "WEAK_PASSWORD", message: "La contraseña temporal no cumple la longitud mínima." });
  }
  const created = await deps.directory.createOperator({
    organizationId: parsed.data.organizationId,
    name,
    email,
    passwordHash: await deps.hashPassword(temporaryPassword),
    actorMembershipId: parsed.data.actorMembershipId,
  });
  if (!created) return err({ code: "EMAIL_TAKEN", message: "Ya existe una persona con ese correo." });
  return ok({ membershipId: created.membershipId, userId: created.userId, name, email, temporaryPassword });
}

/** Restablece la contraseña de un operador. Un propietario no se restablece desde aquí. */
export async function resetOperatorPassword(
  raw: ResetOperatorPasswordInput,
  deps: PersonDeps,
): Promise<Result<TemporaryPasswordIssued, PersonError>> {
  const parsed = ResetInput.safeParse(raw);
  if (!parsed.success) return err({ code: "INVALID_INPUT", message: "Datos no válidos." });
  const person = await deps.directory.findMember(parsed.data.organizationId, parsed.data.membershipId);
  if (!person) return err({ code: "NOT_FOUND", message: "La persona no existe en esta organización." });
  if (person.role !== OPERATOR_MEMBERSHIP_ROLE) {
    return err({ code: "NOT_OPERATOR", message: "Solo se restablecen contraseñas de operadores." });
  }
  const temporaryPassword = deps.generateTemporaryPassword();
  if (temporaryPassword.length < MIN_PASSWORD_LENGTH) {
    return err({ code: "WEAK_PASSWORD", message: "La contraseña temporal no cumple la longitud mínima." });
  }
  await deps.directory.resetPassword({
    organizationId: parsed.data.organizationId,
    membershipId: person.membershipId,
    userId: person.userId,
    passwordHash: await deps.hashPassword(temporaryPassword),
    actorMembershipId: parsed.data.actorMembershipId,
  });
  return ok({
    membershipId: person.membershipId,
    userId: person.userId,
    name: person.name,
    email: person.email,
    temporaryPassword,
  });
}

export interface ChangeTemporaryPasswordInput {
  userId: string;
  currentPassword: string;
  newPassword: string;
}

/**
 * Cambio obligatorio: solo si la cuenta tiene la marca pendiente. Verifica la contraseña actual
 * (la temporal) y exige una nueva distinta de la actual con la longitud mínima.
 */
export async function changeTemporaryPassword(
  input: ChangeTemporaryPasswordInput,
  deps: ChangePasswordDeps,
): Promise<Result<{ changed: true }, PersonError>> {
  const credential = await deps.directory.credentialOf(input.userId);
  if (!credential || !credential.mustChangePassword) {
    return err({ code: "NOT_PENDING", message: "No hay ningún cambio de contraseña pendiente." });
  }
  if (!credential.passwordHash) return err({ code: "INVALID_CURRENT_PASSWORD", message: "La contraseña actual no es válida." });
  const matches = await deps.verifyPassword({ hash: credential.passwordHash, password: input.currentPassword });
  if (!matches) return err({ code: "INVALID_CURRENT_PASSWORD", message: "La contraseña actual no es válida." });
  if (input.newPassword.length < MIN_PASSWORD_LENGTH) {
    return err({ code: "WEAK_PASSWORD", message: `La contraseña debe tener al menos ${MIN_PASSWORD_LENGTH} caracteres.` });
  }
  if (input.newPassword === input.currentPassword) {
    return err({ code: "WEAK_PASSWORD", message: "La nueva contraseña debe ser distinta de la temporal." });
  }
  await deps.directory.completePasswordChange(input.userId, await deps.hashPassword(input.newPassword));
  return ok({ changed: true });
}
