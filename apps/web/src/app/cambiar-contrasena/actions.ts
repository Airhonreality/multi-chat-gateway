"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { verifyPassword, hashPassword } from "better-auth/crypto";
import { changeTemporaryPassword, type PersonErrorCode } from "@agency/core";
import { pendingPasswordChangeUserId } from "@/lib/auth/better-auth";
import { getRuntime } from "@/lib/runtime";
import { strings } from "@/lib/strings";
import type { ChangePasswordFormState } from "./state";

/*
 * Cambio obligatorio de contraseña (D-02). Solo para la identidad con cambio pendiente: la lee de la
 * cookie de Better Auth, no de una sesión de aplicación (el guard de la app ya la deniega). Verifica la
 * temporal, guarda la nueva y borra la marca. Después entra a la bandeja.
 */

const COPY = strings.changePassword;

function errorFor(code: PersonErrorCode): string {
  switch (code) {
    case "INVALID_CURRENT_PASSWORD":
      return COPY.invalidCurrent;
    case "WEAK_PASSWORD":
      return COPY.weak;
    case "NOT_PENDING":
      return COPY.notPending;
    default:
      return COPY.error;
  }
}

export async function changePasswordAction(
  _prev: ChangePasswordFormState,
  formData: FormData,
): Promise<ChangePasswordFormState> {
  const userId = await pendingPasswordChangeUserId(await headers());
  if (!userId) return { ok: false, error: COPY.notPending };
  const currentPassword = String(formData.get("currentPassword") ?? "");
  const newPassword = String(formData.get("newPassword") ?? "");
  const confirmation = String(formData.get("confirmPassword") ?? "");
  if (newPassword !== confirmation) return { ok: false, error: COPY.mismatch };

  const runtime = await getRuntime();
  if (runtime.mode !== "live") return { ok: false, error: COPY.error };
  const result = await changeTemporaryPassword(
    { userId, currentPassword, newPassword },
    {
      directory: runtime.container.people,
      hashPassword,
      verifyPassword: ({ hash, password }) => verifyPassword({ hash, password }),
    },
  );
  if (!result.ok) return { ok: false, error: errorFor(result.error.code) };
  redirect("/inbox");
}
