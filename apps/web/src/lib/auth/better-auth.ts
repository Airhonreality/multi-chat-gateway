import { randomUUID } from "node:crypto";
import { betterAuth, type BetterAuthOptions } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { authSchema } from "@agency/db/auth-schema";
import { findActiveMembershipsForUser } from "@agency/db/auth-membership";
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
 * Live: el adaptador necesita una conexión de base. Hasta que la instancia live tenga driver de
 * base (Neon, pendiente: requiere la dependencia y `DATABASE_URL` del titular), `LIVE_STORE` es
 * `undefined` y la lectura de sesión falla cerrada (401). Ver docs/decisions/e12-seguridad.md.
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
    // Registro público deshabilitado: las cuentas las da de alta el titular (docs/deploy/checklist.md).
    emailAndPassword: { enabled: true, disableSignUp: true },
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

/** Almacén de la instancia live. `undefined` mientras no haya driver de base configurado. */
let LIVE_STORE: AuthStore | undefined;

/** Solo para el arranque live cuando exista driver de base. Las pruebas no lo usan. */
export function setLiveAuthStore(store: AuthStore | undefined): void {
  LIVE_STORE = store;
  liveAuth = null;
}

let liveAuth: AppAuth | null = null;

export function getLiveAuth(env: { AUTH_SECRET?: string | undefined; APP_URL?: string | undefined }): AppAuth {
  if (!LIVE_STORE) {
    throw new AuthNotConfiguredError("Better Auth sin adaptador de base de datos (pendiente en live)");
  }
  if (!env.AUTH_SECRET || !env.APP_URL) {
    throw new AuthNotConfiguredError("Better Auth requiere AUTH_SECRET y APP_URL");
  }
  liveAuth ??= createAuth({ secret: env.AUTH_SECRET, baseURL: env.APP_URL, database: LIVE_STORE.database });
  return liveAuth;
}

export function getLiveLookup(): MembershipLookup {
  if (!LIVE_STORE) throw new AuthNotConfiguredError("Better Auth sin adaptador de base de datos (pendiente en live)");
  return LIVE_STORE.lookupMemberships;
}

/**
 * Sesión de aplicación para un usuario autenticado. Devuelve null si el usuario no tiene exactamente
 * una membresía activa con un rol de aplicación. Varias membresías se rechazan hasta que exista un
 * selector de organización.
 */
export async function toAppSession(userId: string, lookup: MembershipLookup): Promise<Session | null> {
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
    source: "better-auth",
  };
}

/** Lee la sesión de Better Auth de las cabeceras y la traduce a sesión de aplicación. */
export async function readSession(auth: AppAuth, headers: Headers, lookup: MembershipLookup): Promise<Session | null> {
  const result = await auth.api.getSession({ headers });
  return result ? toAppSession(result.user.id, lookup) : null;
}

/** Lectura de la sesión live desde las cabeceras. Cualquier error equivale a "sin sesión". */
export async function betterAuthSession(headers: Headers): Promise<Session | null> {
  try {
    const auth = getLiveAuth({ AUTH_SECRET: process.env.AUTH_SECRET, APP_URL: process.env.APP_URL });
    return await readSession(auth, headers, getLiveLookup());
  } catch (error) {
    const logLevel = error instanceof AuthNotConfiguredError ? "warn" : "error";
    logger[logLevel]("auth.live_session_failed", {
      reason: error instanceof AuthNotConfiguredError ? "not_configured" : "error",
      message: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}
