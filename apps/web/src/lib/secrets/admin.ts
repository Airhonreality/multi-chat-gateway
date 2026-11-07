import { headers } from "next/headers";
import type { LiveContainer } from "@agency/db";
import { decideAccess } from "@/lib/auth/guard";
import { resolveSession } from "@/lib/auth/session";
import type { Session } from "@/lib/auth/types";
import { getRuntime } from "@/lib/runtime";
import { secretProbesFromEnv, type SecretProbes } from "./probes";
import type { SecretsAdminPort } from "@agency/core";

/*
 * Acceso de administración para las pantallas de canales e IA y sus acciones: sesión con
 * `admin:manage` y contenedor live con clave maestra. Sin sesión, el resultado es "anonymous"
 * (la página redirige a /acceso); sin permiso, "forbidden"; en mock o sin base, "unavailable".
 */

export type AdminGate =
  | {
      kind: "ok";
      session: Session;
      container: LiveContainer;
      secrets: SecretsAdminPort;
      probes: SecretProbes;
    }
  | { kind: "anonymous" }
  | { kind: "forbidden" }
  | { kind: "unavailable"; reason: string };

export async function adminGate(): Promise<AdminGate> {
  const session = await resolveSession(process.env, await headers());
  if (!session) return { kind: "anonymous" };
  if (!decideAccess(session, "admin:manage").allowed) return { kind: "forbidden" };
  try {
    const runtime = await getRuntime();
    if (runtime.mode !== "live") return { kind: "unavailable", reason: "Esta pantalla necesita DATA_MODE=live." };
    if (!runtime.container.secretsAdmin) return { kind: "unavailable", reason: "Falta la clave maestra (ENCRYPTION_MASTER_KEY)." };
    return {
      kind: "ok",
      session,
      container: runtime.container,
      secrets: runtime.container.secretsAdmin,
      probes: secretProbesFromEnv(process.env),
    };
  } catch {
    return { kind: "unavailable", reason: "La base de datos no responde." };
  }
}

export function gateError(gate: Exclude<AdminGate, { kind: "ok" }>): string {
  if (gate.kind === "anonymous") return "Inicia sesión para continuar.";
  if (gate.kind === "forbidden") return "No tienes permiso para esta acción.";
  return gate.reason;
}
