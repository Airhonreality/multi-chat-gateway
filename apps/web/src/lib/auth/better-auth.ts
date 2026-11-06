import { betterAuth, type BetterAuthOptions } from "better-auth";
import { logger } from "@/lib/log/logger";
import { parseRole } from "./policy";
import type { Session } from "./types";

/**
 * Better Auth (E12, hallazgo B; I-04 diferido a E12). Es una librería, no un servicio: los
 * usuarios, sesiones y cuentas viven en la base de la instancia.
 *
 * Campos propios del usuario: la organización, la membresía y el rol de aplicación. Se fijan
 * en servidor (`input: false`): nadie puede elegirlos desde el cliente.
 *
 * Estado: la fábrica `createAuth` está probada con el adaptador en memoria de Better Auth. En
 * `DATA_MODE=live` NO hay adaptador de base todavía (las tablas `user`, `session`, `account` y
 * `verification` no existen en `packages/db`), así que `betterAuthSession` falla cerrado: sin
 * sesión, 401 en todas las rutas protegidas. Ver `docs/decisions/e12-seguridad.md`.
 */

export const USER_ADDITIONAL_FIELDS = {
  organizationId: { type: "string", required: false, input: false },
  membershipId: { type: "string", required: false, input: false },
  role: { type: "string", required: false, input: false },
} as const;

export interface AuthConfig {
  secret: string;
  baseURL: string;
  database: BetterAuthOptions["database"];
}

export function createAuth(config: AuthConfig) {
  return betterAuth({
    secret: config.secret,
    baseURL: config.baseURL,
    database: config.database,
    emailAndPassword: { enabled: true, disableSignUp: true },
    user: { additionalFields: USER_ADDITIONAL_FIELDS },
  });
}

export type AppAuth = ReturnType<typeof createAuth>;

export class AuthNotConfiguredError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AuthNotConfiguredError";
  }
}

/**
 * Adaptador de base para live. Pendiente: requiere las tablas de Better Auth en `packages/db`
 * y la conexión a Neon. Mientras sea `undefined`, la autenticación live no está configurada.
 */
const LIVE_DATABASE: BetterAuthOptions["database"] | undefined = undefined;

let liveAuth: AppAuth | null = null;

export function getLiveAuth(
  env: { AUTH_SECRET?: string | undefined; APP_URL?: string | undefined },
  database: BetterAuthOptions["database"] | undefined = LIVE_DATABASE,
): AppAuth {
  if (!database) {
    throw new AuthNotConfiguredError("Better Auth sin adaptador de base de datos (pendiente en live)");
  }
  if (!env.AUTH_SECRET || !env.APP_URL) {
    throw new AuthNotConfiguredError("Better Auth requiere AUTH_SECRET y APP_URL");
  }
  liveAuth ??= createAuth({ secret: env.AUTH_SECRET, baseURL: env.APP_URL, database });
  return liveAuth;
}

/**
 * Traduce la sesión de Better Auth a la sesión de aplicación. Devuelve null si falta cualquier
 * campo de autorización o si el rol no es válido.
 */
export function toAppSession(result: {
  user: { id: string; organizationId?: unknown; membershipId?: unknown; role?: unknown };
}): Session | null {
  const role = parseRole(result.user.role);
  const { organizationId, membershipId } = result.user;
  if (!role || typeof organizationId !== "string" || typeof membershipId !== "string") return null;
  return { userId: result.user.id, organizationId, membershipId, role, source: "better-auth" };
}

/** Lectura de la sesión live desde las cabeceras. Cualquier error equivale a "sin sesión". */
export async function betterAuthSession(headers: Headers): Promise<Session | null> {
  try {
    const auth = getLiveAuth({ AUTH_SECRET: process.env.AUTH_SECRET, APP_URL: process.env.APP_URL });
    const result = await auth.api.getSession({ headers });
    return result ? toAppSession(result) : null;
  } catch (error) {
    logger.error("auth.live_session_failed", {
      reason: error instanceof AuthNotConfiguredError ? "not_configured" : "error",
      message: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}
