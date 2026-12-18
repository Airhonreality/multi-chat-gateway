/*
 * Re-registro de desarrollo de un gateway Baileys con su identidad guardada en gateway.json.
 * Uso (con la base parada o sin otro proceso abierto sobre el mismo PGlite):
 *   node --env-file=apps/web/.env.local --import <tsx loader> apps/web/scripts/reregistrar-gateway.ts \
 *     [--organizacion <uuid>]
 * Variables: PGLITE_DATA_DIR (obligatoria, base viva), ENCRYPTION_MASTER_KEY (clave maestra de secretos),
 * GATEWAY_DATA_DIR (opcional, por defecto apps/gateway-baileys/data).
 *
 * No imprime el secreto compartido ni la clave. Usa el mismo repositorio y almacén de secretos que el
 * emparejamiento (apps/web/src/lib/gateway-reregistro.ts).
 */
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { createLiveContainer, openDatabase, organizations, parseMasterKey } from "@agency/db";
import { readStoredConfig } from "../../gateway-baileys/src/pairing";
import { reregistrarGatewayDesarrollo } from "../src/lib/gateway-reregistro";

const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

function argumento(nombre: string): string | undefined {
  const i = process.argv.indexOf(nombre);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main(): Promise<void> {
  const dataDirPglite = process.env.PGLITE_DATA_DIR?.trim();
  if (!dataDirPglite) throw new Error("PGLITE_DATA_DIR es obligatorio (base viva)");
  const masterKeyB64 = process.env.ENCRYPTION_MASTER_KEY;
  if (!masterKeyB64) throw new Error("ENCRYPTION_MASTER_KEY es obligatoria");

  const gatewayDataDir = process.env.GATEWAY_DATA_DIR?.trim() || path.join(raiz, "apps/gateway-baileys/data");
  const stored = readStoredConfig(gatewayDataDir);
  if (!stored) throw new Error(`No hay gateway.json en ${gatewayDataDir}`);

  const container = await createLiveContainer({
    pglite: dataDirPglite,
    masterKey: parseMasterKey(masterKeyB64),
    realMode: true,
  });
  try {
    const orgs = await container.client.db.select({ id: organizations.id, name: organizations.name }).from(organizations);
    const elegida = argumento("--organizacion") ?? (orgs.length === 1 ? orgs[0]!.id : undefined);
    if (!elegida) throw new Error(`Hay ${orgs.length} organizaciones: indica --organizacion <uuid>`);
    if (!orgs.some((o) => o.id === elegida)) throw new Error("La organización indicada no existe en la base");

    const resultado = await reregistrarGatewayDesarrollo(
      { gateways: container.gateways, secretsAdmin: container.secretsAdmin! },
      {
        organizationId: elegida,
        membershipId: null,
        gatewayId: stored.gatewayId,
        sharedSecret: stored.sharedSecret,
        displayName: "Gateway WhatsApp (re-registro)",
      },
    );
    if (!resultado.ok) throw new Error(resultado.error);
    console.log(JSON.stringify({
      gatewayId: stored.gatewayId,
      organizationId: elegida,
      channelId: resultado.channelId,
      creado: resultado.creado,
      gatewayJsonOrganizationId: stored.organizationId,
      coincideOrganizacion: stored.organizationId === elegida,
    }));
    if (stored.organizationId !== elegida) {
      console.warn("AVISO: la organización de gateway.json no coincide; los eventos inbound del gateway se rechazan (403) hasta actualizar esa identidad.");
    }
  } finally {
    await container.close();
  }
}

main().catch((error: unknown) => {
  console.error("reregistro fallido:", error instanceof Error ? error.message : String(error));
  process.exit(1);
});
