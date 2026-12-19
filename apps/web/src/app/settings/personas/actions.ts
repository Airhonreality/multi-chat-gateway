"use server";

import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { hashPassword } from "better-auth/crypto";
import { inviteOperator, resetOperatorPassword, type PeopleDirectory, type PersonError } from "@agency/core";
import { decideAccess } from "@/lib/auth/guard";
import { resolveSession } from "@/lib/auth/session";
import { getRuntime } from "@/lib/runtime";
import { strings } from "@/lib/strings";
import { generateTemporaryPassword } from "./temporary-password";
import type { PeopleFormState } from "./state";

/*
 * Acciones de Personas (D-02). Solo el propietario: cada una vuelve a comprobar `people:manage` con
 * decideAccess sobre la sesión. La contraseña temporal sale en la respuesta de la acción, una sola vez;
 * no se guarda en claro ni en registros.
 */

const COPY = strings.people;

type OwnerContext =
  | { ok: true; organizationId: string; actorMembershipId: string; people: PeopleDirectory }
  | { ok: false; error: string };

async function ownerContext(): Promise<OwnerContext> {
  const session = await resolveSession(process.env, await headers());
  if (!session) return { ok: false, error: COPY.signIn };
  if (!decideAccess(session, "people:manage").allowed) return { ok: false, error: COPY.forbidden };
  const runtime = await getRuntime();
  if (runtime.mode !== "live") return { ok: false, error: COPY.unavailable };
  return {
    ok: true,
    organizationId: session.organizationId,
    actorMembershipId: session.membershipId,
    people: runtime.container.people,
  };
}

function errorFor(error: PersonError): string {
  switch (error.code) {
    case "EMAIL_TAKEN":
      return COPY.emailTaken;
    case "NOT_OPERATOR":
      return COPY.notOperator;
    case "NOT_FOUND":
      return COPY.notFound;
    case "INVALID_INPUT":
      return COPY.invalidInput;
    default:
      return COPY.genericError;
  }
}

/** Alta de un operador: nombre y correo. Devuelve la contraseña temporal una sola vez. */
export async function inviteOperatorAction(_prev: PeopleFormState, formData: FormData): Promise<PeopleFormState> {
  const ctx = await ownerContext();
  if (!ctx.ok) return { ok: false, error: ctx.error };
  const name = String(formData.get("name") ?? "");
  const email = String(formData.get("email") ?? "");
  const result = await inviteOperator(
    { organizationId: ctx.organizationId, actorMembershipId: ctx.actorMembershipId, name, email },
    { directory: ctx.people, hashPassword, generateTemporaryPassword: () => generateTemporaryPassword() },
  );
  revalidatePath("/settings");
  if (!result.ok) return { ok: false, error: errorFor(result.error) };
  return {
    ok: true,
    issued: {
      kind: "invite",
      name: result.value.name,
      email: result.value.email,
      temporaryPassword: result.value.temporaryPassword,
    },
  };
}

/** Restablecimiento de un operador desde la lista. Vuelve a exigir el cambio y cierra sus sesiones. */
export async function resetOperatorPasswordAction(_prev: PeopleFormState, formData: FormData): Promise<PeopleFormState> {
  const ctx = await ownerContext();
  if (!ctx.ok) return { ok: false, error: ctx.error };
  const membershipId = String(formData.get("membershipId") ?? "");
  const result = await resetOperatorPassword(
    { organizationId: ctx.organizationId, actorMembershipId: ctx.actorMembershipId, membershipId },
    { directory: ctx.people, hashPassword, generateTemporaryPassword: () => generateTemporaryPassword() },
  );
  revalidatePath("/settings");
  if (!result.ok) return { ok: false, error: errorFor(result.error) };
  return {
    ok: true,
    issued: {
      kind: "reset",
      name: result.value.name,
      email: result.value.email,
      temporaryPassword: result.value.temporaryPassword,
    },
  };
}
