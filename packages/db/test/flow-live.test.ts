import { flowContract, type FlowHarness } from "@agency/core/test/flow-contract";
import { CHANNELS, CONTACTS, CONVERSATIONS, DevSecretsPort, ORG_CARPINTERIA, ORG_FUNDACION } from "@agency/mock";
import { createLiveContainer } from "../src/live-container";
import { openMigrated } from "./helpers";

/* E5 · contenedor live (PGlite con RLS): el mismo flujo de caso de uso que el mock. */

flowContract("live (PGlite + RLS)", async (): Promise<FlowHarness> => {
  const client = await openMigrated();
  const c = await createLiveContainer({ pglite: client, secrets: new DevSecretsPort() });
  const conv = CONVERSATIONS[4]!;
  const contact = CONTACTS.find((x) => x.id === conv.contactId)!;
  return {
    c,
    receipts: c.receipts,
    target: {
      organizationId: ORG_CARPINTERIA.id,
      otherOrganizationId: ORG_FUNDACION.id,
      channelId: CHANNELS[0]!.id,
      conversationId: conv.id,
      contactExternalId: contact.phoneE164!,
      contactName: contact.displayName,
    },
    close: () => client.close(),
  };
});
