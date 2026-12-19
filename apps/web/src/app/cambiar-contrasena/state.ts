/** Estado del formulario de cambio obligatorio de contraseña (fuera de actions.ts: "use server" solo exporta funciones). */
export interface ChangePasswordFormState {
  ok: boolean;
  error?: string;
}

export const INITIAL_CHANGE_PASSWORD_STATE: ChangePasswordFormState = { ok: false };
