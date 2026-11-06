import { NextResponse } from "next/server";
import { logger } from "@/lib/log/logger";
import { can, type Permission } from "./policy";
import { resolveSession, type LiveSessionReader, type SessionEnv } from "./session";
import type { Session } from "./types";

/**
 * Guardia por ruta (E12, hallazgo B). Cada manejador de API llama a `requireSession` antes de
 * tocar el runtime. Sin sesión: 401. Sesión sin el permiso: 403. Las decisiones son funciones
 * puras (`decideAccess`) para probarlas sin servidor.
 */

export type AccessDecision =
  | { allowed: true; status: 200 }
  | { allowed: false; status: 401; code: "UNAUTHENTICATED"; message: string }
  | { allowed: false; status: 403; code: "FORBIDDEN"; message: string };

export function decideAccess(session: Session | null, permission: Permission): AccessDecision {
  if (!session) {
    return { allowed: false, status: 401, code: "UNAUTHENTICATED", message: "Sesión requerida" };
  }
  if (!can(session.role, permission)) {
    return { allowed: false, status: 403, code: "FORBIDDEN", message: "No tienes permiso para esta acción" };
  }
  return { allowed: true, status: 200 };
}

export type GuardOutcome = { ok: true; session: Session } | { ok: false; response: NextResponse };

/**
 * Comprueba sesión y permiso. Registra las denegaciones con la ruta sin query string (la query
 * puede llevar datos sensibles) y sin cabeceras.
 */
export async function requireSession(
  request: Request,
  permission: Permission,
  env: SessionEnv = process.env,
  readLive?: LiveSessionReader,
): Promise<GuardOutcome> {
  const session = await resolveSession(env, request.headers, readLive);
  const decision = decideAccess(session, permission);
  if (session && decision.allowed) return { ok: true, session };

  // Aquí la decisión es de denegación: decideAccess solo permite con sesión.
  const denied = decision.allowed
    ? { status: 401 as const, code: "UNAUTHENTICATED" as const, message: "Sesión requerida" }
    : decision;
  const path = new URL(request.url).pathname;
  logger.warn("auth.denied", { status: denied.status, code: denied.code, permission, path });
  return {
    ok: false,
    response: NextResponse.json({ error: { code: denied.code, message: denied.message } }, { status: denied.status }),
  };
}
