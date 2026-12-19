/*
 * Estado de los formularios de Personas (D-02). Fuera de actions.ts: un archivo "use server" solo exporta
 * funciones async. La contraseña temporal viaja aquí una sola vez, hasta el siguiente render del formulario.
 */
export interface PeopleFormState {
  ok: boolean;
  error?: string;
  fields?: Record<string, string>;
  issued?: {
    kind: "invite" | "reset";
    name: string;
    email: string;
    temporaryPassword: string;
  };
}

export const INITIAL_PEOPLE_FORM_STATE: PeopleFormState = { ok: false };
