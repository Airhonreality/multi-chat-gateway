import type { SecretMeta, SecretsAdminPort } from "@agency/core";
import type { SecretName } from "./catalog";
import type { ProbeInput, ProbeResult, SecretProbes } from "./probes";

/*
 * Alta, rotación y consulta de secretos de nivel 1 desde la UI (docs/06, sección 4.2). Flujo de alta:
 * formato y prueba remota -> cifrado y escritura (SecretsAdminPort) -> auditoría (dentro del puerto).
 * Nada de este módulo recibe ni devuelve el valor más allá de la prueba y la escritura. Los errores
 * y resultados llevan solo mensajes y huellas.
 */

export interface SecretDeps {
  secrets: SecretsAdminPort;
  probes: SecretProbes;
}

export type StoreOutcome =
  | { ok: true; replaced: boolean; fingerprint: string; keyVersion: number; detail: string }
  | { ok: false; reason: string };

/** Solo la prueba, sin guardar. Es el botón "Probar". */
export function probeSecret(deps: SecretDeps, input: ProbeCallInput): Promise<ProbeResult> {
  return deps.probes.check(probeInputOf(input));
}

/** Entrada de la prueba que el llamador puede dar (URL base y modelo solo para las claves de IA). */
export interface ProbeCallInput {
  name: SecretName;
  value: string;
  channelExternalId?: string | undefined;
  baseUrl?: string | undefined;
  testModel?: string | undefined;
}

function probeInputOf(input: ProbeCallInput): ProbeInput {
  return {
    name: input.name,
    value: input.value,
    ...(input.channelExternalId !== undefined ? { channelExternalId: input.channelExternalId } : {}),
    ...(input.baseUrl !== undefined ? { baseUrl: input.baseUrl } : {}),
    ...(input.testModel !== undefined ? { testModel: input.testModel } : {}),
  };
}

/** Prueba y, si pasa, guarda cifrado. Es el botón "Guardar". Rotar y dar de alta son la misma operación. */
export async function storeSecret(
  deps: SecretDeps,
  input: ProbeCallInput & {
    organizationId: string;
    membershipId: string | null;
  },
): Promise<StoreOutcome> {
  const probe = await deps.probes.check(probeInputOf(input));
  if (!probe.ok) return { ok: false, reason: probe.reason };
  const put = await deps.secrets.put({ organizationId: input.organizationId, name: input.name }, input.value, {
    membershipId: input.membershipId,
  });
  return { ok: true, replaced: put.replaced, fingerprint: put.fingerprint, keyVersion: put.keyVersion, detail: probe.detail };
}

/** Metadatos (nombre, versión de clave, huella, fecha). Nunca el valor. */
export function describeSecret(deps: SecretDeps, organizationId: string, name: SecretName): Promise<SecretMeta | null> {
  return deps.secrets.meta({ organizationId, name });
}
