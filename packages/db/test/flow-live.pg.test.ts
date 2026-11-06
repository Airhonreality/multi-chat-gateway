import { flowContract, type FlowHarness } from "@agency/core/test/flow-contract";
import { CHANNELS, CONTACTS, CONVERSATIONS, DevSecretsPort, ORG_CARPINTERIA, ORG_FUNDACION } from "@agency/mock";
import { createLiveContainer } from "../src/live-container";
import { createPgTestDatabase, describePg } from "./pg-helpers";

/* E5 · contenedor live sobre Postgres real: el mismo guion de flujo que flow-live.test.ts (PGlite). */

flowContract(
  "live (Postgres real + RLS)",
  async (): Promise<FlowHarness> => {
    const pgt = await createPgTestDatabase();
    const c = await createLiveContainer({ databaseUrl: pgt.url, secrets: new DevSecretsPort() });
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
      close: async () => {
        await c.close();
        await pgt.dispose();
      },
    };
  },
  describePg,
);
