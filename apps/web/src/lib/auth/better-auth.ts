import { randomUUID } from "node:crypto";
import { betterAuth, type BetterAuthOptions } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { authSchema } from "@agency/db/auth-schema";
import { findActiveMembershipsForUser } from "@agency/db/auth-membership";
import type { LiveContainer } from "@agency/db";
import { getRuntime } from "@/lib/runtime";
import { logger } from "@/lib/log/logger";
import { MEMBERSHIP_ROLE_MAP } from "./policy";
import type { Session } from "./types";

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

/** Lo que necesita la autenticación de una instancia: adaptador de Better Auth y búsqueda de membresías. */
export interface AuthStore {
  database: BetterAuthOptions["database"];
  lookupMemberships: MembershipLookup;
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
  };
}

/**
 * Sesión de aplicación para un usuario autenticado. Devuelve null si el usuario no tiene exactamente
 * una membresía activa con un rol de aplicación. Varias membresías se rechazan hasta que exista un
 * selector de organización.
 */
export async function toAppSession(
  userId: string,
  lookup: MembershipLookup,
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
    email,
    source: "better-auth",
  };
}

/** Lee la sesión de Better Auth de las cabeceras y la traduce a sesión de aplicación. */
export async function readSession(auth: AppAuth, headers: Headers, lookup: MembershipLookup): Promise<Session | null> {
  const result = await auth.api.getSession({ headers });
  return result ? toAppSession(result.user.id, lookup, result.user.email) : null;
}

/** Better Auth y búsqueda de membresías de una instancia live, ligados a su contenedor (una vez). */
interface LiveAuthentication {
  auth: AppAuth;
  lookup: MembershipLookup;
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
    const { auth, lookup } = liveAuthFor(runtime.container, {
      AUTH_SECRET: process.env.AUTH_SECRET,
      APP_URL: process.env.APP_URL,
    });
    return await readSession(auth, headers, lookup);
  } catch (error) {
    logger.error("auth.live_session_failed", {
      reason: error instanceof AuthNotConfiguredError ? "not_configured" : "error",
      message: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}
