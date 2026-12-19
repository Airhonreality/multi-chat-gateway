import { DEMO_MEMBERSHIP_ID, DEMO_ORG_ID } from "@/lib/inbox-view";
import { parseRole } from "./policy";
import { betterAuthSession } from "./better-auth";
import type { Session } from "./types";

export type { Session } from "./types";

export interface SessionEnv {
  DATA_MODE?: string | undefined;
  NODE_ENV?: string | undefined;
  /** Solo en mock: rol del usuario fijo (`admin` por defecto). Permite probar el RBAC sin cuentas. */
  MOCK_SESSION_ROLE?: string | undefined;
}

export const MOCK_USER_ID = "33333333-3333-4333-8333-333333333333";

/**
 * Nombre del usuario fijo de mock. ES UN FIXTURE, no un usuario real: el puerto de sesión de mock no
 * tiene cuenta. Solo aparece con DATA_MODE=mock y nunca en live.
 */
export const MOCK_USER_NAME = "Usuario de demostración (mock)";

/**
 * Puerta del puerto de sesión de mock. Igual que la del simulador: solo DATA_MODE=mock y
 * NODE_ENV distinto de production. En cualquier otro caso no existe usuario fijo.
 */
export function mockSessionEnabled(env: SessionEnv): boolean {
  return env.DATA_MODE === "mock" && env.NODE_ENV !== "production";
}

/** Usuario fijo del puerto de sesión de mock. Un rol mal escrito no cae a admin: no hay sesión. */
export function mockSession(env: SessionEnv): Session | null {
  const role = env.MOCK_SESSION_ROLE === undefined ? "admin" : parseRole(env.MOCK_SESSION_ROLE);
  if (!role) return null;
  return {
    userId: MOCK_USER_ID,
    organizationId: DEMO_ORG_ID,
    membershipId: DEMO_MEMBERSHIP_ID,
    role,
    name: MOCK_USER_NAME,
    source: "mock-session-port",
  };
}

export type LiveSessionReader = (headers: Headers) => Promise<Session | null>;

/**
 * Resuelve la sesión de la petición. Fail-closed: si no hay usuario fijo permitido y la lectura
 * de Better Auth falla o no existe, el resultado es null.
 */
export async function resolveSession(
  env: SessionEnv,
  headers: Headers,
  readLive: LiveSessionReader = betterAuthSession,
): Promise<Session | null> {
  if (mockSessionEnabled(env)) return mockSession(env);
  return readLive(headers);
}
