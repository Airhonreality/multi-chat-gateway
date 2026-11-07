import { hashPassword } from "better-auth/crypto";
import type { LiveContainer } from "@agency/db";
import { secretProbesFromEnv } from "@/lib/secrets/probes";
import type { SetupDeps } from "./service";

/** Dependencias del asistente sobre el contenedor live. Null si el contenedor no tiene clave maestra. */
export function setupDepsFor(container: LiveContainer, env: Record<string, string | undefined>): SetupDeps | null {
  if (!container.secretsAdmin) return null;
  return {
    instance: container.instance,
    secrets: container.secretsAdmin,
    probes: secretProbesFromEnv(env),
    hashPassword,
  };
}
