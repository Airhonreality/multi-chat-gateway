import { randomUUID } from "node:crypto";
import { betterAuth, type BetterAuthOptions } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { authSchema } from "@agency/db/auth-schema";
import { findActiveMembershipsForUser } from "@agency/db/auth-membership";
import { mustChangePasswordFor, type Db, type LiveContainer } from "@agency/db";
import { getRuntime } from "@/lib/runtime";
import { logger } from "@/lib/log/logger";
import { MEMBERSHIP_ROLE_MAP } from "./policy";
import type { Session } from "./types";
import { displayName } from "./account";

/**
 * Better Auth 1.7.18 (E12, hallazgo B; versión exacta en apps/web/package.json).
 *
 * Es una librería, no un servicio: usuarios, sesiones y cuentas viven en la base de la instancia
 * (tablas `user`, `session`, `account`, `verification` de `packages/db`, migración 0003).
 *
 * Roles: Better Auth no guarda el rol. La sesión de aplicación se construye en cada lectura desde
 * `memberships` (`app_membership_for_user`): una sola membresía activa con rol mapeado
 * (`MEMBERSHIP_ROLE_MAP`). Sin membresía, con varias, o con `viewer`, no hay sesión de aplicación.
 *
 * Live: el adaptador usa la conexión Postgres del contenedor live (`DATABASE_URL`). Sin cookie de
 * sesión la lectura responde sin sesión; con cookie y sin configuración, falla con error.
 */

export class AuthNotConfiguredError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AuthNotConfiguredError";
  }
}

/** Membresía tal como la devuelve la base (valor de `membership_role` sin traducir). */
export interface AuthMembership {
  membershipId: string;
  organizationId: string;
  role: string;
}

export type MembershipLookup = (userId: string) => Promise<AuthMembership[]>;

/** ¿Tiene el usuario una contraseña temporal pendiente de cambio (D-02)? */
export type PasswordStateLookup = (userId: string) => Promise<boolean>;

/** Lo que necesita la autenticación de una instancia: adaptador de Better Auth, membresías y cambio pendiente. */
export interface AuthStore {
  database: BetterAuthOptions["database"];
  lookupMemberships: MembershipLookup;
  mustChangePassword: PasswordStateLookup;
}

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
    // Registro público habilitado: cualquier usuario puede crear su cuenta.
    emailAndPassword: { enabled: true, disableSignUp: false },
    // Ids uuid generados en la aplicación: `memberships.user_id` es uuid, así que el id de usuario
    // debe poder guardarse ahí. ("uuid" delegaría el id en la base y Better Auth no lo rellena.)
    advanced: { database: { generateId: () => randomUUID() } },
  });
}

export type AppAuth = ReturnType<typeof createAuth>;

/**
 * Adaptador Drizzle de Better Auth sobre el esquema de `@agency/db`. Acepta cualquier instancia
 * Drizzle de Postgres (PGlite en pruebas; el driver de Neon en live cuando esté instalado).
 */
export function drizzleAuthDatabase(db: unknown): BetterAuthOptions["database"] {
  return drizzleAdapter(db as never, { provider: "pg", schema: authSchema });
}

/** Almacén de autenticación para una conexión Drizzle de Postgres. */
type AuthDb = Parameters<typeof findActiveMembershipsForUser>[0];

export function authStoreFor(db: AuthDb): AuthStore {
  return {
    database: drizzleAuthDatabase(db),
    lookupMemberships: (userId) => findActiveMembershipsForUser(db, userId),
    mustChangePassword: (userId) => mustChangePasswordFor(db as Db, userId),
  };
}

/**
 * Sesión de aplicación para un usuario autenticado. Devuelve null si el usuario no tiene exactamente
 * una membresía activa con un rol de aplicación. Varias membresías se rechazan hasta que exista un
 * selector de organización. El nombre (opcional) viene del mismo registro de usuario que ya se leyó.
 */
export async function toAppSession(
  userId: string,
  lookup: MembershipLookup,
  name: string | null = null,
  email: string | null = null,
): Promise<Session | null> {
  const rows = await lookup(userId);
  if (rows.length > 1) logger.warn("auth.membership_not_unique", { memberships: rows.length });
  if (rows.length !== 1) return null;
  const [row] = rows;
  const role = row ? MEMBERSHIP_ROLE_MAP[row.role] ?? null : null;
  if (!row || !role) return null;
  return {
    userId,
    organizationId: row.organizationId,
    membershipId: row.membershipId,
    role,
    name: displayName(name),
    email,
    source: "better-auth",
  };
}

/**
 * Lee la sesión de Better Auth de las cabeceras y la traduce a sesión de aplicación.
 * D-02: si el usuario tiene una contraseña temporal pendiente, no hay sesión de aplicación (null). Así
 * todas las rutas y páginas que usan resolveSession deniegan el acceso hasta que cambie la contraseña.
 * El flujo de cambio lee la identidad con `pendingPasswordChangeUserId`.
 */
export async function readSession(
  auth: AppAuth,
  headers: Headers,
  lookup: MembershipLookup,
  mustChange?: PasswordStateLookup,
): Promise<Session | null> {
  const result = await auth.api.getSession({ headers });
  if (!result) return null;
  if (mustChange && (await mustChange(result.user.id))) return null;
  return toAppSession(result.user.id, lookup, result.user.name, result.user.email);
}

/**
 * Identidad de la sesión de Better Auth cuando hay un cambio de contraseña pendiente. Null si no hay
 * sesión o si no hay nada pendiente. Solo lo usan /acceso y /cambiar-contrasena.
 */
export async function readPendingPasswordChange(
  auth: AppAuth,
  headers: Headers,
  mustChange: PasswordStateLookup,
): Promise<string | null> {
  const result = await auth.api.getSession({ headers });
  if (!result) return null;
  return (await mustChange(result.user.id)) ? result.user.id : null;
}

/** Better Auth y búsqueda de membresías de una instancia live, ligados a su contenedor (una vez). */
interface LiveAuthentication {
  auth: AppAuth;
  lookup: MembershipLookup;
  mustChange: PasswordStateLookup;
}

const LIVE_AUTH = new WeakMap<LiveContainer, LiveAuthentication>();

/**
 * Better Auth sobre la conexión Postgres del contenedor live (tablas user, session, account y
 * verification de la migración 0003). Sin AUTH_SECRET o APP_URL no hay autenticación: lanza.
 */
export function liveAuthFor(
  container: LiveContainer,
  env: { AUTH_SECRET?: string | undefined; APP_URL?: string | undefined },
): LiveAuthentication {
  if (!env.AUTH_SECRET || !env.APP_URL) {
    throw new AuthNotConfiguredError("Better Auth requiere AUTH_SECRET y APP_URL");
  }
  let entry = LIVE_AUTH.get(container);
  if (!entry) {
    const store = authStoreFor(container.client.db);
    entry = {
      auth: createAuth({ secret: env.AUTH_SECRET, baseURL: env.APP_URL, database: store.database }),
      lookup: store.lookupMemberships,
      mustChange: store.mustChangePassword,
    };
    LIVE_AUTH.set(container, entry);
  }
  return entry;
}

/** Autenticación de la instancia live. En mock no existe: lanza AuthNotConfiguredError. */
export async function liveAuthentication(): Promise<LiveAuthentication> {
  const runtime = await getRuntime();
  if (runtime.mode !== "live") throw new AuthNotConfiguredError("Better Auth solo existe con DATA_MODE=live");
  return liveAuthFor(runtime.container, { AUTH_SECRET: process.env.AUTH_SECRET, APP_URL: process.env.APP_URL });
}

/** Cookie de sesión de Better Auth presente en la petición. Sin ella no hay nada que leer. */
function hasSessionCookie(headers: Headers): boolean {
  return (headers.get("cookie") ?? "").includes("session_token=");
}

/**
 * Lectura de la sesión live desde las cabeceras. Sin cookie de sesión responde null sin tocar la
 * base. Cualquier fallo (configuración incompleta, base no disponible) responde null, es decir, sin
 * acceso (fail-closed), y el motivo queda en el registro de error con los nombres de variables, sin
 * valores. Las rutas de la guarda responden 401 o redirigen a /acceso.
 */
export async function betterAuthSession(headers: Headers): Promise<Session | null> {
  if (!hasSessionCookie(headers)) return null;
  try {
    const runtime = await getRuntime();
    if (runtime.mode !== "live") return null;
    const { auth, lookup, mustChange } = liveAuthFor(runtime.container, {
      AUTH_SECRET: process.env.AUTH_SECRET,
      APP_URL: process.env.APP_URL,
    });
    return await readSession(auth, headers, lookup, mustChange);
  } catch (error) {
    logger.error("auth.live_session_failed", {
      reason: error instanceof AuthNotConfiguredError ? "not_configured" : "error",
      message: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

/**
 * Usuario con cambio de contraseña pendiente en la petición (D-02), o null. Misma política fail-closed
 * que betterAuthSession: cualquier fallo responde null y no concede nada.
 */
export async function pendingPasswordChangeUserId(headers: Headers): Promise<string | null> {
  if (!hasSessionCookie(headers)) return null;
  try {
    const runtime = await getRuntime();
    if (runtime.mode !== "live") return null;
    const { auth, mustChange } = liveAuthFor(runtime.container, {
      AUTH_SECRET: process.env.AUTH_SECRET,
      APP_URL: process.env.APP_URL,
    });
    return await readPendingPasswordChange(auth, headers, mustChange);
  } catch (error) {
    logger.error("auth.pending_password_check_failed", {
      reason: error instanceof AuthNotConfiguredError ? "not_configured" : "error",
    });
    return null;
  }
}
