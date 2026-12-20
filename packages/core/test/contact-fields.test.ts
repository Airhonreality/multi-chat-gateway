import { describe, expect, it } from "vitest";
import { ingestInbound, type ContactIdentityRepository, type Contact } from "../src";
import { channelIdentityId } from "../src/identity";
import { CHANNEL, FixedClock, ORG, SequentialIds, T0, emptyPorts, inboundEvent, newConversation, withUow } from "./fakes";

const LID = "280293961420929@lid";
const PN = "573126314409@s.whatsapp.net";
const PHONE = "+573126314409";
const NUMBER_CONTACT = "c0000000-0000-4000-8000-000000000011";
const NUMBER_CONV = "b0000000-0000-4000-8000-000000000011";

class FakeContactIdentities implements ContactIdentityRepository {
  rows = new Map<string, { contactId: string }>();
  async saveAlias(input: { channelId: string; externalId: string; contactId: string }): Promise<void> {
    const key = `${input.channelId}|${input.externalId}`;
    if (!this.rows.has(key)) this.rows.set(key, { contactId: input.contactId });
  }
}

function setup() {
  const base = emptyPorts();
  const contactIdentities = new FakeContactIdentities();
  const ports = withUow({ ...base, contactIdentities });
  const deps = { ...ports, clock: new FixedClock(T0), ids: new SequentialIds() };
  return { ports, deps, contactIdentities };
}

function contact(over: Partial<Contact>): Contact {
  return {
    id: NUMBER_CONTACT,
    organizationId: ORG,
    displayName: "(sin nombre)",
    phoneE164: null,
    email: null,
    tags: [],
    stageId: null,
    projectId: null,
    segment: "lead",
    notesPinned: null,
    createdAt: T0,
    updatedAt: T0,
    ...over,
  };
}

const ingest = (event: ReturnType<typeof inboundEvent>, deps: ReturnType<typeof setup>["deps"]) =>
  ingestInbound({ event, organizationId: ORG, channelId: CHANNEL, signatureVerified: true }, deps);

function lidEvent(providerEventId: string, over: Record<string, unknown> = {}) {
  return inboundEvent({
    providerEventId,
    providerMessageId: providerEventId,
    externalContactId: LID,
    alternateContactId: PN,
    contactDisplayName: null,
    ...over,
  } as Partial<ReturnType<typeof inboundEvent>>);
}

describe("teléfono del contacto (phone_e164) al ingerir", () => {
  it("un @lid con número conocido crea el contacto con su teléfono E.164", async () => {
    const { ports, deps } = setup();
    const res = await ingest(lidEvent("wamid.P001"), deps);

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const conv = await ports.conversations.findById(res.value.conversationId!, ORG);
    const saved = ports.contacts.items.get(conv!.contactId);
    expect(saved?.phoneE164).toBe(PHONE);
  });

  it("un @lid con número conocido rellena el teléfono de un contacto que lo tenía en null", async () => {
    const { ports, deps } = setup();
    await ports.conversations.save(
      newConversation({
        id: NUMBER_CONV,
        contactId: NUMBER_CONTACT,
        identityId: channelIdentityId(ORG, PN),
        chatJid: PN,
        lastSeq: 5,
        version: 5,
      }),
    );
    await ports.contacts.upsert(contact({ displayName: "(sin nombre)", phoneE164: null }));

    const res = await ingest(lidEvent("wamid.P002"), deps);

    expect(res.ok).toBe(true);
    expect(ports.contacts.items.get(NUMBER_CONTACT)?.phoneE164).toBe(PHONE);
  });

  it("un mensaje de número normal (@s.whatsapp.net) también guarda su teléfono en el contacto", async () => {
    const { ports, deps } = setup();
    const res = await ingest(inboundEvent({ providerEventId: "wamid.P003", externalContactId: PN, alternateContactId: undefined }), deps);

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const conv = await ports.conversations.findById(res.value.conversationId!, ORG);
    expect(ports.contacts.items.get(conv!.contactId)?.phoneE164).toBe(PHONE);
  });

  it("un teléfono ya guardado no se sobrescribe", async () => {
    const { ports, deps } = setup();
    await ports.conversations.save(
      newConversation({ id: NUMBER_CONV, contactId: NUMBER_CONTACT, identityId: channelIdentityId(ORG, PN), chatJid: PN, lastSeq: 5, version: 5 }),
    );
    await ports.contacts.upsert(contact({ phoneE164: "+34600000001" }));

    await ingest(lidEvent("wamid.P004"), deps);

    expect(ports.contacts.items.get(NUMBER_CONTACT)?.phoneE164).toBe("+34600000001");
  });
});

describe("nombre del contacto con el pushName del tiempo real", () => {
  it("un contacto con nombre provisional '(sin nombre)' recibe el pushName", async () => {
    const { ports, deps } = setup();
    await ports.conversations.save(
      newConversation({ id: NUMBER_CONV, contactId: NUMBER_CONTACT, identityId: channelIdentityId(ORG, PN), chatJid: PN, lastSeq: 5, version: 5 }),
    );
    await ports.contacts.upsert(contact({ displayName: "(sin nombre)" }));

    await ingest(lidEvent("wamid.N001", { contactDisplayName: "Ana Pérez" }), deps);

    expect(ports.contacts.items.get(NUMBER_CONTACT)?.displayName).toBe("Ana Pérez");
  });

  it("un contacto cuyo nombre es el JID en bruto recibe el pushName", async () => {
    const { ports, deps } = setup();
    await ports.conversations.save(
      newConversation({ id: NUMBER_CONV, contactId: NUMBER_CONTACT, identityId: channelIdentityId(ORG, PN), chatJid: PN, lastSeq: 5, version: 5 }),
    );
    await ports.contacts.upsert(contact({ displayName: PN }));

    await ingest(lidEvent("wamid.N002", { contactDisplayName: "Luis" }), deps);

    expect(ports.contacts.items.get(NUMBER_CONTACT)?.displayName).toBe("Luis");
  });

  it("un nombre ya elegido (por ejemplo en la agenda) no se sobrescribe con el pushName", async () => {
    const { ports, deps } = setup();
    await ports.conversations.save(
      newConversation({ id: NUMBER_CONV, contactId: NUMBER_CONTACT, identityId: channelIdentityId(ORG, PN), chatJid: PN, lastSeq: 5, version: 5 }),
    );
    // Nombre elegido en la agenda (rango 3, DP2): un pushName (rango 1) no lo sustituye.
    await ports.contacts.upsert(contact({ displayName: "Mi cliente", displayNameRango: 3 }));

    await ingest(lidEvent("wamid.N003", { contactDisplayName: "Ana" }), deps);

    expect(ports.contacts.items.get(NUMBER_CONTACT)?.displayName).toBe("Mi cliente");
  });

  it("sin pushName el nombre provisional se mantiene", async () => {
    const { ports, deps } = setup();
    await ports.conversations.save(
      newConversation({ id: NUMBER_CONV, contactId: NUMBER_CONTACT, identityId: channelIdentityId(ORG, PN), chatJid: PN, lastSeq: 5, version: 5 }),
    );
    await ports.contacts.upsert(contact({ displayName: "(sin nombre)" }));

    await ingest(lidEvent("wamid.N004", { contactDisplayName: null }), deps);

    expect(ports.contacts.items.get(NUMBER_CONTACT)?.displayName).toBe("(sin nombre)");
  });
});

describe("teléfono único por organización (contacts_org_phone_unique)", () => {
  it("si otro contacto ya tiene ese teléfono, la ingesta no escribe el teléfono y no falla", async () => {
    const { ports, deps } = setup();
    const other = "c0000000-0000-4000-8000-0000000000aa";
    await ports.contacts.upsert(contact({ id: other, displayName: "Otro", phoneE164: PHONE }));

    const res = await ingest(lidEvent("wamid.U001"), deps);

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const conv = await ports.conversations.findById(res.value.conversationId!, ORG);
    expect(ports.contacts.items.get(conv!.contactId)?.phoneE164).toBeNull();
    expect(ports.contacts.items.get(other)?.phoneE164).toBe(PHONE);
  });
});

describe("nombre del contacto por rango y marca (DP2, unidad 2b)", () => {
  // El pushName del evento en vivo lleva su marca en occurredAt (ISO), y esa es la marca que se compara.
  const ANTES = "2026-12-18T09:00:00.000Z";
  const DESPUES = "2026-12-18T11:00:00.000Z";

  it("un pushName más reciente sustituye al pushName guardado (mismo rango, marca más nueva)", async () => {
    const { ports, deps } = setup();
    await ports.conversations.save(
      newConversation({ id: NUMBER_CONV, contactId: NUMBER_CONTACT, identityId: channelIdentityId(ORG, PN), chatJid: PN, lastSeq: 5, version: 5 }),
    );
    await ports.contacts.upsert(contact({ displayName: "Ana vieja", displayNameRango: 1, displayNameMarca: Date.parse(ANTES) }));

    await ingest(lidEvent("wamid.R001", { contactDisplayName: "Ana nueva", occurredAt: DESPUES }), deps);

    expect(ports.contacts.items.get(NUMBER_CONTACT)?.displayName).toBe("Ana nueva");
  });

  it("un pushName más antiguo que el guardado no lo sustituye aunque llegue después", async () => {
    const { ports, deps } = setup();
    await ports.conversations.save(
      newConversation({ id: NUMBER_CONV, contactId: NUMBER_CONTACT, identityId: channelIdentityId(ORG, PN), chatJid: PN, lastSeq: 5, version: 5 }),
    );
    await ports.contacts.upsert(contact({ displayName: "Ana nueva", displayNameRango: 1, displayNameMarca: Date.parse(DESPUES) }));

    await ingest(lidEvent("wamid.R002", { contactDisplayName: "Ana vieja", occurredAt: ANTES }), deps);

    expect(ports.contacts.items.get(NUMBER_CONTACT)?.displayName).toBe("Ana nueva");
  });

  it("un nombre heredado sin rango (anterior a la migración) cede ante un pushName de rango 1", async () => {
    const { ports, deps } = setup();
    await ports.conversations.save(
      newConversation({ id: NUMBER_CONV, contactId: NUMBER_CONTACT, identityId: channelIdentityId(ORG, PN), chatJid: PN, lastSeq: 5, version: 5 }),
    );
    await ports.contacts.upsert(contact({ displayName: "Mi cliente" }));

    await ingest(lidEvent("wamid.R003", { contactDisplayName: "Ana", occurredAt: DESPUES }), deps);

    expect(ports.contacts.items.get(NUMBER_CONTACT)?.displayName).toBe("Ana");
  });
});
