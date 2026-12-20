import type { HistoryEventV2, InboundEventV1 } from "@agency/contracts";
import { describe, expect, it } from "vitest";
import {
  ingestHistoryEvent,
  ingestInbound,
  type ContactIdentityRepository,
  type JobPort,
  type UseCaseResult,
} from "../src";
import { channelIdentityId } from "../src/identity";
import { CHANNEL, FixedClock, ORG, SequentialIds, T0, emptyPorts, inboundEvent, withUow } from "./fakes";

/**
 * Unidad 2g (D78): el participante de un grupo se identifica como un chat. Si su teléfono es conocido (alternateJid o JID de
 * teléfono), su fila es la de ese teléfono y su @lid queda como alias. Si no, la fila por @lid con su alias, como antes. Un chat
 * individual de ese mismo teléfono (o de ese @lid) usa la misma fila: no se crea otra. Datos sintéticos.
 */

const GRUPO = "120363000000000000@g.us";
const LID = "200000000000002@lid";
const PN = "5215500000002@s.whatsapp.net";
const TELEFONO = "+5215500000002";
const T09 = "2024-06-01T09:00:00.000Z";
const T10 = "2024-06-01T10:00:00.000Z";
const T11 = "2024-06-01T11:00:00.000Z";
const T12 = "2024-06-01T12:00:00.000Z";
const HOUR = 3_600_000;
const ms = (iso: string) => Date.parse(iso);

/** Alias de identidad (contact_identities) por (canal, id externo), como la tabla real. */
class FakeContactIdentities implements ContactIdentityRepository {
  rows = new Map<string, { contactId: string }>();
  async saveAlias(input: { channelId: string; externalId: string; contactId: string }): Promise<void> {
    const key = `${input.channelId}|${input.externalId}`;
    if (!this.rows.has(key)) this.rows.set(key, { contactId: input.contactId });
  }
  async findContactIdByExternalId(input: { channelId: string; externalId: string }): Promise<string | null> {
    return this.rows.get(`${input.channelId}|${input.externalId}`)?.contactId ?? null;
  }
}

function setup() {
  const contactIdentities = new FakeContactIdentities();
  const ports = withUow({ ...emptyPorts(), contactIdentities });
  const jobs: JobPort = { async emit() {} };
  const deps = { ...ports, clock: new FixedClock(T0), ids: new SequentialIds(), jobs };
  return { ports, deps, contactIdentities };
}

type Deps = ReturnType<typeof setup>["deps"];
type Ports = ReturnType<typeof setup>["ports"];

/** Mensaje de texto de un grupo escrito por `participant` (sintético). */
function enGrupo(id: string, participant: Record<string, unknown>, occurredAt: string): InboundEventV1 {
  return inboundEvent({
    provider: "baileys-gateway",
    providerEventId: id,
    providerMessageId: id,
    externalContactId: GRUPO,
    contactDisplayName: null,
    occurredAt,
    participant,
  } as Partial<InboundEventV1>);
}

/** Mensaje en vivo de un chat individual con el JID indicado (sin @lid en el evento salvo que el JID lo sea). */
function chat(id: string, externalContactId: string, nombre: string | null, occurredAt: string): InboundEventV1 {
  return inboundEvent({
    provider: "baileys-gateway",
    providerEventId: id,
    providerMessageId: id,
    externalContactId,
    contactDisplayName: nombre,
    occurredAt,
  } as Partial<InboundEventV1>);
}

/** Chat individual que llega por el historial, con el JID indicado. */
function historial(providerMessageId: string, chatJid: string, chatDisplayName: string | null): HistoryEventV2 {
  return {
    schemaVersion: 2,
    organizationId: ORG,
    channelId: CHANNEL,
    provider: "baileys-gateway",
    providerMessageId,
    chatJid,
    chatKind: "individual",
    chatDisplayName,
    direction: "inbound",
    senderJid: null,
    senderDisplayName: null,
    occurredAt: new Date(T0.getTime() - 3 * HOUR).toISOString(),
    quotedProviderMessageId: null,
    editedAt: null,
    deletedAt: null,
    content: { type: "text", text: "Hola" },
    origin: "history",
  } as HistoryEventV2;
}

async function ingerir(event: InboundEventV1, deps: Deps) {
  const res = await ingestInbound({ event, organizationId: ORG, channelId: CHANNEL, signatureVerified: true }, deps);
  if (!res.ok) throw new Error(`la ingesta debía funcionar: ${res.error.code}`);
  return res.value;
}

function unwrap<T>(res: UseCaseResult<T>): T {
  if (!res.ok) throw new Error(`${res.error.code}: ${res.error.message}`);
  return res.value;
}

/** Filas de personas: el grupo tiene su propia fila (con su JID como nombre) y no cuenta para esta unidad. */
const filas = (ports: Ports) => [...ports.contacts.items.values()].filter((c) => c.displayName !== GRUPO);
const filasDeTelefono = (ports: Ports) => filas(ports).filter((c) => c.phoneE164 === TELEFONO);

describe("participante @lid con teléfono conocido: su fila es la del teléfono (unidad 2g, D78)", () => {
  it("(c1) con alternateJid, la fila del participante es la de su teléfono (con E.164) y el @lid queda como su alias", async () => {
    const { ports, deps, contactIdentities } = setup();
    await ingerir(
      enGrupo("g-c1", { jid: LID, displayName: "Carla Prueba", displayNameRango: 1, displayNameMarca: ms(T11), alternateJid: PN }, T11),
      deps,
    );

    expect(filas(ports)).toHaveLength(1);
    expect(filas(ports)[0]).toMatchObject({ phoneE164: TELEFONO, displayName: "Carla Prueba", displayNameRango: 1, displayNameMarca: ms(T11) });
    expect(contactIdentities.rows.get(`${CHANNEL}|${LID}`)?.contactId).toBe(filas(ports)[0]!.id);
  });

  it("(c2) el remitente del mensaje lleva su JID @lid y el nombre de su fila", async () => {
    const { ports, deps } = setup();
    const res = await ingerir(
      enGrupo("g-c2", { jid: LID, displayName: "Carla Prueba", displayNameRango: 1, displayNameMarca: ms(T11), alternateJid: PN }, T11),
      deps,
    );

    expect(ports.messages.items.get(res.messageId!)).toMatchObject({ senderJid: LID, senderDisplayName: "Carla Prueba" });
  });

  it("(c3) un alternateJid que no es teléfono no cambia la identidad: la fila queda por su @lid", async () => {
    const { ports, deps, contactIdentities } = setup();
    await ingerir(
      enGrupo("g-c3", { jid: LID, displayName: "Carla Prueba", displayNameRango: 1, displayNameMarca: ms(T11), alternateJid: "280293961420930@lid" }, T11),
      deps,
    );

    expect(filasDeTelefono(ports)).toHaveLength(0);
    expect(filas(ports)).toHaveLength(1);
    expect(contactIdentities.rows.get(`${CHANNEL}|${LID}`)?.contactId).toBe(filas(ports)[0]!.id);
  });

  it("(c4) el mismo participante sin teléfono y después con él: una sola fila, que pasa a tener su teléfono", async () => {
    const { ports, deps, contactIdentities } = setup();
    await ingerir(enGrupo("g-c4a", { jid: LID, displayName: "Carla Prueba", displayNameRango: 1, displayNameMarca: ms(T10) }, T10), deps);
    await ingerir(
      enGrupo("g-c4b", { jid: LID, displayName: "Carla Prueba", displayNameRango: 1, displayNameMarca: ms(T11), alternateJid: PN }, T11),
      deps,
    );

    expect(filas(ports)).toHaveLength(1);
    expect(filas(ports)[0]).toMatchObject({ phoneE164: TELEFONO });
    expect(contactIdentities.rows.get(`${CHANNEL}|${LID}`)?.contactId).toBe(filas(ports)[0]!.id);
  });

  it("(c5) un chat @lid sin mapeo llegado antes que el participante con su teléfono: una sola fila, que pasa a tener el teléfono", async () => {
    const { ports, deps, contactIdentities } = setup();
    await ingerir(chat("ind-c5", LID, "Carla wa", T10), deps);
    await ingerir(
      enGrupo("g-c5", { jid: LID, displayName: "Carla Prueba", displayNameRango: 1, displayNameMarca: ms(T11), alternateJid: PN }, T11),
      deps,
    );

    expect(filas(ports)).toHaveLength(1);
    expect(filas(ports)[0]).toMatchObject({ phoneE164: TELEFONO });
    expect(contactIdentities.rows.get(`${CHANNEL}|${LID}`)?.contactId).toBe(filas(ports)[0]!.id);
  });
});

describe("chat individual del mismo teléfono: la misma fila, sin fila nueva (unidad 2g, D78)", () => {
  it("(d1) un chat individual de ese teléfono, después del participante, usa la misma fila", async () => {
    const { ports, deps } = setup();
    await ingerir(
      enGrupo("g-d1", { jid: LID, displayName: "Carla Prueba", displayNameRango: 1, displayNameMarca: ms(T11), alternateJid: PN }, T11),
      deps,
    );
    const res = await ingerir(chat("ind-d1", PN, "Carla wa", T12), deps);

    expect(filas(ports)).toHaveLength(1);
    const conversacion = await ports.conversations.findById(res.conversationId!, ORG);
    expect(conversacion).toMatchObject({ identityId: channelIdentityId(ORG, PN) });
    expect(conversacion?.contactId).toBe(filas(ports)[0]!.id);
  });

  it("(d2) al revés: primero el chat de ese teléfono y después el participante @lid con su teléfono usan la misma fila", async () => {
    const { ports, deps, contactIdentities } = setup();
    const primero = await ingerir(chat("ind-d2", PN, "Carla wa", T10), deps);
    await ingerir(
      enGrupo("g-d2", { jid: LID, displayName: "Carla Prueba", displayNameRango: 1, displayNameMarca: ms(T11), alternateJid: PN }, T11),
      deps,
    );

    expect(filas(ports)).toHaveLength(1);
    const conversacion = await ports.conversations.findById(primero.conversationId!, ORG);
    expect(contactIdentities.rows.get(`${CHANNEL}|${LID}`)?.contactId).toBe(conversacion!.contactId);
  });

  it("(d3) un chat de ese teléfono llegado por el historial usa la misma fila que el participante", async () => {
    const { ports, deps } = setup();
    await ingerir(
      enGrupo("g-d3", { jid: LID, displayName: "Carla Prueba", displayNameRango: 1, displayNameMarca: ms(T11), alternateJid: PN }, T11),
      deps,
    );
    const res = unwrap(
      await ingestHistoryEventWith(historial("HIST-2G-D3", PN, "Carla hist"), deps),
    );

    expect(filas(ports)).toHaveLength(1);
    const conversacion = await ports.conversations.findById(res.conversationId, ORG);
    expect(conversacion?.contactId).toBe(filas(ports)[0]!.id);
  });
});

describe("participante sin teléfono conocido: fila por @lid con alias, como antes (unidad 2g, D78)", () => {
  it("(e1) un participante @lid sin teléfono tiene una sola fila con su alias, aunque escriba dos veces", async () => {
    const { ports, deps, contactIdentities } = setup();
    const participante = { jid: LID, displayName: "Dani Prueba", displayNameRango: 1, displayNameMarca: ms(T11) };
    await ingerir(enGrupo("g-e1a", participante, T11), deps);
    await ingerir(enGrupo("g-e1b", participante, T12), deps);

    const porNombre = filas(ports).filter((c) => c.displayName === "Dani Prueba");
    expect(porNombre).toHaveLength(1);
    expect(porNombre[0]!.phoneE164).toBeNull();
    expect(contactIdentities.rows.get(`${CHANNEL}|${LID}`)?.contactId).toBe(porNombre[0]!.id);
  });

  it("(e2) un chat individual @lid sin teléfono conocido queda con su @lid como clave y usa la fila de ese @lid", async () => {
    const { ports, deps } = setup();
    await ingerir(enGrupo("g-e2", { jid: LID, displayName: "Dani Prueba", displayNameRango: 1, displayNameMarca: ms(T11) }, T11), deps);
    const res = await ingerir(chat("ind-e2", LID, "Dani wa", T12), deps);

    expect(filas(ports)).toHaveLength(1);
    const conversacion = await ports.conversations.findById(res.conversationId!, ORG);
    expect(conversacion).toMatchObject({ identityId: channelIdentityId(ORG, LID) });
    expect(conversacion?.contactId).toBe(filas(ports)[0]!.id);
  });

  it("(f1) un participante con JID de teléfono va a la fila de su teléfono, sin alias", async () => {
    const { ports, deps, contactIdentities } = setup();
    const res = await ingerir(enGrupo("g-f1", { jid: PN, displayName: "Carla Prueba", displayNameRango: 1, displayNameMarca: ms(T11) }, T11), deps);

    expect(filasDeTelefono(ports)).toHaveLength(1);
    expect(ports.messages.items.get(res.messageId!)).toMatchObject({ senderJid: PN, senderDisplayName: "Carla Prueba" });
    expect(contactIdentities.rows.size).toBe(0);
  });
});

/** Ingesta por historial con las mismas dependencias que la ingesta en vivo de la prueba. */
function ingestHistoryEventWith(event: HistoryEventV2, deps: Deps) {
  return ingestHistoryEvent({ event, organizationId: ORG, channelId: CHANNEL, signatureVerified: true }, deps);
}
