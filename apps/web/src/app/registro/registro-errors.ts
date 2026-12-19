/** Campos del formulario de primer uso, tal como los nombra la API y el formulario. */
export const REGISTRO_CAMPOS = ["organizationName", "name", "email", "password"] as const;
export type RegistroCampo = (typeof REGISTRO_CAMPOS)[number];

/** Mensaje por campo. Solo aparece el campo que tiene error. */
export type RegistroFieldErrors = Partial<Record<RegistroCampo, string>>;

/** Forma mínima de una incidencia de validación (Zod: `path` y `message`). */
export interface ValidationIssue {
  path: ReadonlyArray<PropertyKey>;
  message: string;
}

function esCampo(valor: unknown): valor is RegistroCampo {
  return typeof valor === "string" && (REGISTRO_CAMPOS as readonly string[]).includes(valor);
}

/**
 * Agrupa las incidencias por campo. Si varias afectan al mismo campo, se queda la primera (la más
 * relevante para el usuario). Las incidencias sin campo conocido no se asignan a ningún campo.
 */
export function erroresPorCampo(issues: ReadonlyArray<ValidationIssue>): RegistroFieldErrors {
  const errores: RegistroFieldErrors = {};
  for (const issue of issues) {
    const campo = issue.path[0];
    if (esCampo(campo) && !errores[campo]) errores[campo] = issue.message;
  }
  return errores;
}

/** Lee `fieldErrors` de una respuesta de error de la API. Ignora cualquier clave que no sea un campo. */
export function leerErroresDeRespuesta(body: unknown): RegistroFieldErrors {
  if (typeof body !== "object" || body === null || !("fieldErrors" in body)) return {};
  const raw = (body as { fieldErrors?: unknown }).fieldErrors;
  if (typeof raw !== "object" || raw === null) return {};
  const errores: RegistroFieldErrors = {};
  for (const campo of REGISTRO_CAMPOS) {
    const mensaje = (raw as Record<string, unknown>)[campo];
    if (typeof mensaje === "string" && mensaje.trim().length > 0) errores[campo] = mensaje;
  }
  return errores;
}
