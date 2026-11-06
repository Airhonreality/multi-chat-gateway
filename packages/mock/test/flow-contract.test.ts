import { flowContract, type FlowHarness } from "@agency/core/test/flow-contract";
import { CONTACTS, CONVERSATIONS, MockContainer, ORG_CARPINTERIA, ORG_FUNDACION, CHANNELS } from "../src";

/* E5 · paridad: el mismo flujo de caso de uso que corre contra el contenedor live (packages/db). */

flowContract("mock (memoria)", async (): Promise<FlowHarness> => {
  const c = new MockContainer({ scenario: "ninguno" });
  const conv = CONVERSATIONS[4]!;
  const contact = CONTACTS.find((x) => x.id === conv.contactId)!;
  return {
    c,
    receipts: c.messages,
    target: {
      organizationId: ORG_CARPINTERIA.id,
      otherOrganizationId: ORG_FUNDACION.id,
      channelId: CHANNELS[0]!.id,
      conversationId: conv.id,
      contactExternalId: contact.phoneE164!,
      contactName: contact.displayName,
    },
    close: async () => {},
  };
});
