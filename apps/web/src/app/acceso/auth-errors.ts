import { strings } from "@/lib/strings";
import type { EstadoPrimerUso } from "@/lib/first-use";

const COPY = strings.auth;

/**
 * Enlace "Crea una cuenta" de /acceso. Solo tiene sentido sin organización, pero esa situación ya
 * redirige a /registro (destinoSinOrganizacion). Con organización (o sin base live) el enlace no se
 * muestra: llevaría a un aviso de "ya hay organización" (CG-19).
 */
export function mostrarEnlaceRegistro(estado: EstadoPrimerUso): boolean {
  return estado === "sin_organizacion";
}

/**
 * Aviso de la pantalla de acceso. `error` es un fallo que impide entrar (rojo, con icono y título);
 * `notice` es información neutral (p. ej. instalación pendiente). Todo aviso tiene título y mensaje
 * no vacíos: el formulario nunca pinta un recuadro sin texto.
 */
export interface LoginNotice {
  tone: "error" | "notice";
  title: string;
  message: string;
  /** Código corto para soporte. Nunca detalles internos. */
  code?: string;
  action?: { href: string; label: string };
}

/** Código del cuerpo de error que el servidor puede enviar: solo letras mayúsculas y guiones bajos. */
const SAFE_CODE = /^[A-Z][A-Z_]{2,40}$/;

function bodyCode(body: unknown): string | undefined {
  if (typeof body !== "object" || body === null || !("error" in body)) return undefined;
  const error = (body as { error?: unknown }).error;
  if (typeof error !== "object" || error === null || !("code" in error)) return undefined;
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" && SAFE_CODE.test(code) ? code : undefined;
}

/** Causa de un 503 de la ruta de Better Auth (`error.reason`). */
function bodyReason(body: unknown): string | undefined {
  if (typeof body !== "object" || body === null || !("error" in body)) return undefined;
  const error = (body as { error?: unknown }).error;
  if (typeof error !== "object" || error === null || !("reason" in error)) return undefined;
  const reason = (error as { reason?: unknown }).reason;
  return typeof reason === "string" ? reason : undefined;
}

/**
 * Traduce una respuesta de fallo de `POST /api/auth/sign-in/email` a un aviso.
 * `status` 0 significa que no hubo respuesta (red caída). Credenciales incorrectas y correo
 * inexistente producen el mismo mensaje (401): no se revela si una cuenta existe.
 */
export function describeSignInFailure(status: number, body: unknown): LoginNotice {
  switch (status) {
    case 0:
      return { tone: "error", title: COPY.networkTitle, message: COPY.network };
    case 400:
      return { tone: "error", title: COPY.checkFieldsTitle, message: COPY.checkFieldsMessage };
    case 401:
      return { tone: "error", title: COPY.credentialsTitle, message: COPY.invalidCredentials };
    case 403:
      return { tone: "error", title: COPY.blockedTitle, message: COPY.blocked };
    case 429:
      return { tone: "error", title: COPY.rateLimitedTitle, message: COPY.rateLimited };
    case 503: {
      // Ruta de Better Auth: error.reason "database" (base caída) o "not_configured" (configuración incompleta).
      if (bodyReason(body) === "database") {
        return { tone: "error", title: COPY.databaseTitle, message: COPY.database, code: "DATABASE_UNAVAILABLE" };
      }
      return { tone: "error", title: COPY.unavailableTitle, message: COPY.unavailable, code: "AUTH_NOT_CONFIGURED" };
    }
    default:
      return {
        tone: "error",
        title: COPY.unexpectedTitle,
        message: COPY.unexpected,
        code: bodyCode(body) ?? `AUTH-${status || "RED"}`,
      };
  }
}

/** Aviso neutral cuando la instalación no está completada (la página lo calcula desde el runtime live). */
export function installationPendingNotice(): LoginNotice {
  return {
    tone: "notice",
    title: COPY.installationTitle,
    message: COPY.installation,
    action: { href: "/setup", label: COPY.installationLink },
  };
}

/** Aviso neutral cuando la sesión caducó (`?motivo=caducada`). */
export function sessionExpiredNotice(): LoginNotice {
  return { tone: "notice", title: COPY.sessionExpiredTitle, message: COPY.sessionExpired };
}

/** Aviso de /registro cerrado: ya existe la organización de este equipo. */
export function organizationExistsNotice(): LoginNotice {
  return { tone: "notice", title: COPY.organizationExistsTitle, message: COPY.organizationExists };
}

export interface LoginFieldErrors {
  email?: string;
  password?: string;
}

/** Validación antes de enviar: mensaje junto a cada campo. */
export function validateLoginFields(email: string, password: string): LoginFieldErrors {
  const errors: LoginFieldErrors = {};
  if (!email) errors.email = COPY.loginEmailRequired;
  else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) errors.email = COPY.loginEmailInvalid;
  if (!password) errors.password = COPY.loginPasswordRequired;
  return errors;
}
