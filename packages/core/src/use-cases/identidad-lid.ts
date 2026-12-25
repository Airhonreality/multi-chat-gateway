import type { UowPorts, UseCaseResult } from "../application";
import type { Clock } from "../ports";
import { channelIdentityId } from "../identity";
import { inUnitOfWork } from "./atomic";

/**
 * Identidad LID de los contactos con conversación (sesión 3 de la ronda de estabilidad). El gateway envía los pares
 * teléfono ↔ @lid que su almacén de Baileys ya conoce, sin consultar a WhatsApp. El núcleo guarda el @lid como identidad
 * alternativa del contacto de la conversación de ese teléfono (contact_identities), para que WhatsApp y la bandeja
 * coincidan. Reglas:
 *   - Sin conversación del teléfono en el canal no se crea nada (ni contacto ni identidad).
 *   - Solo se acepta un teléfono @s.whatsapp.net y un LID @lid; cualquier otra cosa se descarta.
 *   - Idempotente: `saveAlias` no cambia una identidad ya guardada, así que repetir la lista no duplica nada.
 *   - Escribe por la unidad de trabajo del núcleo, como el resto de identidades (R6).
 */

export interface MapeoLid {
  /** Número del chat (JID @s.whatsapp.net). */
  telefono: string;
  /** @lid del mismo contacto según el almacén de Baileys. */
  lid: string;
}

export interface RegistrarIdentidadesLidInput {
  organizationId: string;
  channelId: string;
  mapeos: readonly MapeoLid[];
}

export interface RegistrarIdentidadesLidOutput {
  /** Pares que llegaron a una conversación del canal con contacto y se pidieron guardar (los ya guardados no cambian). */
  aplicados: number;
}

export async function registrarIdentidadesLid(
  input: RegistrarIdentidadesLidInput,
  deps: UowPorts & { clock: Clock },
): Promise<UseCaseResult<RegistrarIdentidadesLidOutput>> {
  return inUnitOfWork(deps, async (tx): Promise<RegistrarIdentidadesLidOutput> => {
    const { organizationId, channelId, mapeos } = input;
    const identities = tx.contactIdentities;
    if (!identities) return { aplicados: 0 };

    const now = deps.clock.now();
    let aplicados = 0;
    for (const { telefono, lid } of mapeos) {
      if (!telefono.endsWith("@s.whatsapp.net") || !lid.endsWith("@lid")) continue;
      const conversacion = await tx.conversations.findByChannelIdentity(channelId, channelIdentityId(organizationId, telefono));
      if (!conversacion || !conversacion.contactId) continue;
      await identities.saveAlias({ organizationId, contactId: conversacion.contactId, channelId, externalId: lid, seenAt: now });
      aplicados += 1;
    }
    return { aplicados };
  });
}
