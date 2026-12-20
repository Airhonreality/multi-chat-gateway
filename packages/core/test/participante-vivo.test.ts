import type { InboundEventV1 } from "@agency/contracts";
import { describe, expect, it } from "vitest";
import { ingestInbound, type Contact, type ContactIdentityRepository } from "../src";
import { CHANNEL, FixedClock, ORG, SequentialIds, T0, emptyPorts, inboundEvent, withUow } from "./fakes";

/**
 * Unidad 2f (D75): el participante de un mensaje de grupo en vivo llega al núcleo. DP2 se aplica a su contacto (se crea su
 * fila si no existe; un nombre real no se sustituye por uno de rango menor) y el remitente del mensaje queda con el nombre
 * resuelto. El resultado no depende del orden de llegada. Datos sintéticos.
 */

const GRUPO = "120363000000000000@g.us";
const PARTICIPANTE = "5215500000002@s.whatsapp.net";
const TELEFONO = "+5215500000002";
const PARTICIPANTE_LID = "200000000000002@lid";
const INDIVIDUAL = "5215500000009@s.whatsapp.net";

const T09 = "2024-06-01T09:00:00.000Z";
const T10 = "2024-06-01T10:00:00.000Z";
const T11 = "2024-06-01T11:00:00.000Z";
const T12 = "2024-06-01T12:00:00.000Z";
const ms = (iso: string) => Date.parse(iso);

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
  const base = emptyPorts();
  const contactIdentities = new FakeContactIdentities();
  const ports = withUow({ ...base, contactIdentities });
  const deps = { ...ports, clock: new FixedClock(T0), ids: new SequentialIds() };
  return { ports, deps, contactIdentities };
}

type Deps = ReturnType<typeof setup>["deps"];
type Ports = ReturnType<typeof setup>["ports"];

/** Mensaje de texto de un grupo; `participant` va solo si se pasa. */
function mensajeDeGrupo(id: string, participant: InboundEventV1["participant"] | undefined, occurredAt: string, over: Partial<InboundEventV1> = {}) {
  return inboundEvent({
    provider: "baileys-gateway",
    providerEventId: id,
    providerMessageId: id,
    externalContactId: GRUPO,
    contactDisplayName: null,
    occurredAt,
    ...(participant ? { participant } : {}),
    ...over,
  } as Partial<InboundEventV1>);
}

async function ingerir(event: InboundEventV1, deps: Deps) {
  const res = await ingestInbound({ event, organizationId: ORG, channelId: CHANNEL, signatureVerified: true }, deps);
  if (!res.ok) throw new Error("la ingesta debía funcionar");
  return res.value;
}

/** Contacto guardado con el teléfono del participante (la fila que el núcleo completa con DP2). */
function filaDelTelefono(ports: Ports): Contact | undefined {
  return [...ports.contacts.items.values()].find((c) => c.phoneE164 === TELEFONO);
}

describe("participante de grupo en vivo: la fila del participante y el remitente (unidad 2f, D75)", () => {
  it("(g0) un mensaje de chat individual no fija remitente (guarda: el camino individual no cambia)", async () => {
    const { ports, deps } = setup();
    const res = await ingerir(
      inboundEvent({ provider: "baileys-gateway", providerEventId: "ind-1", providerMessageId: "ind-1", externalContactId: INDIVIDUAL, contactDisplayName: "Ana wa", occurredAt: T10 }),
      deps,
    );

    const mensaje = ports.messages.items.get(res.messageId!);
    expect(mensaje).not.toHaveProperty("senderJid");
    expect(mensaje).not.toHaveProperty("senderDisplayName");
  });

  it("(g1) la fila del participante se crea con su nombre (rango 1, marca del mensaje) y el grupo no toma ese nombre", async () => {
    const { ports, deps } = setup();
    const res = await ingerir(
      mensajeDeGrupo("g-1", { jid: PARTICIPANTE, displayName: "Carla Prueba", displayNameRango: 1, displayNameMarca: ms(T11) }, T11),
      deps,
    );

    expect(filaDelTelefono(ports)).toMatchObject({ displayName: "Carla Prueba", displayNameRango: 1, displayNameMarca: ms(T11) });
    const conversacion = await ports.conversations.findById(res.conversationId!, ORG);
    expect(ports.contacts.items.get(conversacion!.contactId)?.displayName).not.toBe("Carla Prueba");
  });

  it("(g2) una agenda posterior sustituye al pushName de la fila del participante", async () => {
    const { ports, deps } = setup();
    await ingerir(mensajeDeGrupo("g-2a", { jid: PARTICIPANTE, displayName: "Carla Prueba", displayNameRango: 1, displayNameMarca: ms(T11) }, T11), deps);
    await ingerir(mensajeDeGrupo("g-2b", { jid: PARTICIPANTE, displayName: "Carla agenda", displayNameRango: 3, displayNameMarca: ms(T09) }, T10), deps);

    expect(filaDelTelefono(ports)).toMatchObject({ displayName: "Carla agenda", displayNameRango: 3, displayNameMarca: ms(T09) });
  });

  it("(g3) un pushName posterior con marca más reciente NO sustituye a la agenda y el remitente queda con la agenda", async () => {
    const { ports, deps } = setup();
    await ingerir(mensajeDeGrupo("g-3a", { jid: PARTICIPANTE, displayName: "Carla agenda", displayNameRango: 3, displayNameMarca: ms(T09) }, T10), deps);
    const tercero = await ingerir(
      mensajeDeGrupo("g-3b", { jid: PARTICIPANTE, displayName: "Carla Prueba", displayNameRango: 1, displayNameMarca: ms(T12) }, T12),
      deps,
    );

    expect(filaDelTelefono(ports)).toMatchObject({ displayName: "Carla agenda", displayNameRango: 3 });
    expect(ports.messages.items.get(tercero.messageId!)).toMatchObject({ senderJid: PARTICIPANTE, senderDisplayName: "Carla agenda" });
  });

  it("(g4) el remitente de cada mensaje de grupo lleva el JID del participante y el nombre resuelto en ese momento", async () => {
    const { ports, deps } = setup();
    const primero = await ingerir(mensajeDeGrupo("g-4a", { jid: PARTICIPANTE, displayName: "Carla Prueba", displayNameRango: 1, displayNameMarca: ms(T11) }, T11), deps);
    const segundo = await ingerir(mensajeDeGrupo("g-4b", { jid: PARTICIPANTE, displayName: "Carla agenda", displayNameRango: 3, displayNameMarca: ms(T09) }, T10), deps);

    expect(ports.messages.items.get(primero.messageId!)).toMatchObject({ senderJid: PARTICIPANTE, senderDisplayName: "Carla Prueba" });
    expect(ports.messages.items.get(segundo.messageId!)).toMatchObject({ senderJid: PARTICIPANTE, senderDisplayName: "Carla agenda" });
  });

  it("(g5) los dos órdenes de llegada (pushName primero o agenda primero) dan la misma fila", async () => {
    const pushName = { jid: PARTICIPANTE, displayName: "Carla Prueba", displayNameRango: 1, displayNameMarca: ms(T12) };
    const agenda = { jid: PARTICIPANTE, displayName: "Carla agenda", displayNameRango: 3, displayNameMarca: ms(T09) };

    const a = setup();
    await ingerir(mensajeDeGrupo("g-5a1", pushName, T12), a.deps);
    await ingerir(mensajeDeGrupo("g-5a2", agenda, T10), a.deps);

    const b = setup();
    await ingerir(mensajeDeGrupo("g-5b1", agenda, T10), b.deps);
    await ingerir(mensajeDeGrupo("g-5b2", pushName, T12), b.deps);

    expect(filaDelTelefono(a.ports)).toMatchObject({ displayName: "Carla agenda", displayNameRango: 3, displayNameMarca: ms(T09) });
    expect(filaDelTelefono(b.ports)).toMatchObject({ displayName: filaDelTelefono(a.ports)!.displayName, displayNameRango: 3, displayNameMarca: ms(T09) });
  });

  it("(g6) un participante sin nombre real no crea fila: el mensaje queda con su JID y sin nombre de remitente", async () => {
    const { ports, deps } = setup();
    const res = await ingerir(mensajeDeGrupo("g-6", { jid: PARTICIPANTE, displayName: null }, T11), deps);

    expect(filaDelTelefono(ports)).toBeUndefined();
    expect(ports.messages.items.get(res.messageId!)).toMatchObject({ senderJid: PARTICIPANTE, senderDisplayName: null });
  });

  it("(g7) un participante @lid sin número crea una sola fila, guarda su alias y la reutiliza en el mensaje siguiente", async () => {
    const { ports, deps, contactIdentities } = setup();
    const participante = { jid: PARTICIPANTE_LID, displayName: "Dani Prueba", displayNameRango: 1, displayNameMarca: ms(T11) };
    await ingerir(mensajeDeGrupo("g-7a", participante, T11), deps);
    await ingerir(mensajeDeGrupo("g-7b", participante, T12), deps);

    const filas = [...ports.contacts.items.values()].filter((c) => c.displayName === "Dani Prueba");
    expect(filas).toHaveLength(1);
    expect(filas[0]!.phoneE164).toBeNull();
    expect(contactIdentities.rows.has(`${CHANNEL}|${PARTICIPANTE_LID}`)).toBe(true);
  });

  it("(g8) un participante que ya es contacto por su teléfono usa esa misma fila y el remitente ve su nombre de agenda", async () => {
    const { ports, deps } = setup();
    await ports.contacts.upsert({
      id: "c-existente",
      organizationId: ORG,
      displayName: "Carla agenda",
      displayNameRango: 3,
      displayNameMarca: ms(T09),
      phoneE164: TELEFONO,
      email: null,
      tags: [],
      stageId: null,
      projectId: null,
      segment: "lead",
      notesPinned: null,
      createdAt: T0,
      updatedAt: T0,
    });
    const res = await ingerir(mensajeDeGrupo("g-8", { jid: PARTICIPANTE, displayName: "Carla Prueba", displayNameRango: 1, displayNameMarca: ms(T11) }, T11), deps);

    const filas = [...ports.contacts.items.values()].filter((c) => c.phoneE164 === TELEFONO);
    expect(filas.map((c) => c.id)).toEqual(["c-existente"]);
    expect(ports.messages.items.get(res.messageId!)).toMatchObject({ senderJid: PARTICIPANTE, senderDisplayName: "Carla agenda" });
  });
});
