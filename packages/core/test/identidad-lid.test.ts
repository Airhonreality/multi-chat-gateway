import { describe, expect, it } from "vitest";
import type { ContactIdentityRepository } from "../src";
import { channelIdentityId, registrarIdentidadesLid, type UseCaseResult } from "../src";
import { CHANNEL, FixedClock, ORG, SequentialIds, T0, emptyPorts, newConversation, withUow } from "./fakes";

/*
 * Identidad LID de los contactos con conversación (ronda de estabilidad, sesión 3). El gateway envía los pares
 * teléfono ↔ @lid que su almacén de Baileys conoce para los chats del canal. El núcleo guarda el @lid como identidad
 * alternativa del contacto de la conversación del teléfono. Sin conversación no crea nada; repetirlo no duplica nada.
 */

const OTRO_CANAL = "55555555-5555-4555-8555-555555555555";
const PN_A = "573126314409@s.whatsapp.net";
const LID_A = "280293961420929@lid";
const PN_B = "34600000002@s.whatsapp.net";
const LID_B = "100000000000001@lid";
const PN_SIN_CONVERSACION = "34600000009@s.whatsapp.net";
const LID_SIN_CONVERSACION = "100000000000009@lid";
const CONTACTO_A = "c0000000-0000-4000-8000-00000000000a";
const CONTACTO_B = "c0000000-0000-4000-8000-00000000000b";

/** Identidades alternativas por (canal, id externo), como la tabla contact_identities (saveAlias idempotente). */
class FakeContactIdentities implements ContactIdentityRepository {
  rows = new Map<string, { contactId: string; externalId: string; channelId: string }>();
  escrituras = 0;
  async saveAlias(input: { organizationId: string; contactId: string; channelId: string; externalId: string }): Promise<void> {
    this.escrituras += 1;
    const key = `${input.channelId}|${input.externalId}`;
    if (!this.rows.has(key)) this.rows.set(key, { contactId: input.contactId, externalId: input.externalId, channelId: input.channelId });
  }
}

function ok<T>(r: UseCaseResult<T>): T {
  if (!r.ok) throw new Error(`caso de uso falló: ${r.error.code}`);
  return r.value;
}

function setup() {
  const base = emptyPorts();
  const contactIdentities = new FakeContactIdentities();
  const ports = withUow({ ...base, contactIdentities });
  const deps = { ...ports, clock: new FixedClock(T0), ids: new SequentialIds() };
  return { ports, deps, contactIdentities };
}

let contador = 0;
function conversacion(jid: string, over: Parameters<typeof newConversation>[0] = {}) {
  contador += 1;
  const id = `b0000000-0000-4000-8000-${String(contador).padStart(12, "0")}`;
  return newConversation({ id, identityId: channelIdentityId(ORG, jid), ...over });
}

const entrada = (mapeos: Array<{ telefono: string; lid: string }>, channelId = CHANNEL) => ({
  organizationId: ORG,
  channelId,
  mapeos,
});

describe("registrarIdentidadesLid: el @lid del almacén se guarda como identidad del contacto con conversación", () => {
  it("(i) un par conocido con conversación en el canal crea la identidad LID apuntando al contacto de la conversación", async () => {
    const { ports, deps, contactIdentities } = setup();
    await ports.conversations.save(conversacion(PN_A, { contactId: CONTACTO_A }));

    const r = ok(await registrarIdentidadesLid(entrada([{ telefono: PN_A, lid: LID_A }]), deps));

    expect(r).toEqual({ aplicados: 1 });
    expect(contactIdentities.rows.get(`${CHANNEL}|${LID_A}`)?.contactId).toBe(CONTACTO_A);
  });

  it("(ii) sin conversación para el teléfono no se crea nada, ni contacto ni identidad", async () => {
    const { deps, contactIdentities } = setup();

    const r = ok(await registrarIdentidadesLid(entrada([{ telefono: PN_SIN_CONVERSACION, lid: LID_SIN_CONVERSACION }]), deps));

    expect(r).toEqual({ aplicados: 0 });
    expect(contactIdentities.rows.size).toBe(0);
  });

  it("(ii) una lista vacía no escribe nada", async () => {
    const { deps, contactIdentities } = setup();
    const r = ok(await registrarIdentidadesLid(entrada([]), deps));
    expect(r).toEqual({ aplicados: 0 });
    expect(contactIdentities.escrituras).toBe(0);
  });

  it("(ii) una conversación sin contacto no crea identidad", async () => {
    const { ports, deps, contactIdentities } = setup();
    await ports.conversations.save(conversacion(PN_A, { contactId: null }));

    ok(await registrarIdentidadesLid(entrada([{ telefono: PN_A, lid: LID_A }]), deps));

    expect(contactIdentities.rows.size).toBe(0);
  });

  it("(iii) repetir la misma lista no duplica identidades y no cambia las ya guardadas", async () => {
    const { ports, deps, contactIdentities } = setup();
    await ports.conversations.save(conversacion(PN_A, { contactId: CONTACTO_A }));
    await ports.conversations.save(conversacion(PN_B, { contactId: CONTACTO_B }));
    const mapeos = [
      { telefono: PN_A, lid: LID_A },
      { telefono: PN_B, lid: LID_B },
    ];

    ok(await registrarIdentidadesLid(entrada(mapeos), deps));
    const primera = new Map(contactIdentities.rows);
    ok(await registrarIdentidadesLid(entrada(mapeos), deps));

    expect(contactIdentities.rows.size).toBe(2);
    expect(contactIdentities.rows).toEqual(primera);
  });

  it("(iii) un par repetido dentro de la misma lista se guarda una sola vez", async () => {
    const { ports, deps, contactIdentities } = setup();
    await ports.conversations.save(conversacion(PN_A, { contactId: CONTACTO_A }));

    ok(await registrarIdentidadesLid(entrada([{ telefono: PN_A, lid: LID_A }, { telefono: PN_A, lid: LID_A }]), deps));

    expect(contactIdentities.rows.size).toBe(1);
  });

  it("(iv) una conversación de otro canal no se toca: la identidad no se crea para este canal", async () => {
    const { ports, deps, contactIdentities } = setup();
    await ports.conversations.save(conversacion(PN_A, { channelId: OTRO_CANAL, contactId: CONTACTO_A }));

    const r = ok(await registrarIdentidadesLid(entrada([{ telefono: PN_A, lid: LID_A }]), deps));

    expect(r).toEqual({ aplicados: 0 });
    expect(contactIdentities.rows.size).toBe(0);
  });

  it("(iv) con conversación en los dos canales, solo se guarda la identidad del canal indicado", async () => {
    const { ports, deps, contactIdentities } = setup();
    await ports.conversations.save(conversacion(PN_A, { channelId: OTRO_CANAL, contactId: CONTACTO_B }));
    await ports.conversations.save(conversacion(PN_A, { contactId: CONTACTO_A }));

    ok(await registrarIdentidadesLid(entrada([{ telefono: PN_A, lid: LID_A }]), deps));

    expect(contactIdentities.rows.size).toBe(1);
    expect(contactIdentities.rows.get(`${CHANNEL}|${LID_A}`)?.contactId).toBe(CONTACTO_A);
  });

  it("(v) un @lid que no es @lid no se guarda (un número en el lugar del LID)", async () => {
    const { ports, deps, contactIdentities } = setup();
    await ports.conversations.save(conversacion(PN_A, { contactId: CONTACTO_A }));

    const r = ok(await registrarIdentidadesLid(entrada([{ telefono: PN_A, lid: PN_A }]), deps));

    expect(r).toEqual({ aplicados: 0 });
    expect(contactIdentities.rows.size).toBe(0);
  });

  it("(v) un teléfono que no es un JID de número (grupo o @lid) no se usa como clave de conversación", async () => {
    const { ports, deps, contactIdentities } = setup();
    const grupo = "120363000000000001@g.us";
    await ports.conversations.save(conversacion(grupo, { contactId: CONTACTO_A }));

    ok(await registrarIdentidadesLid(entrada([{ telefono: grupo, lid: LID_A }, { telefono: LID_B, lid: LID_A }]), deps));

    expect(contactIdentities.rows.size).toBe(0);
  });

  it("sin repositorio de identidades (adaptador que no los guarda) no hace nada y no falla", async () => {
    const base = emptyPorts();
    const ports = withUow({ ...base });
    const deps = { ...ports, clock: new FixedClock(T0), ids: new SequentialIds() };
    await ports.conversations.save(conversacion(PN_A, { contactId: CONTACTO_A }));

    const r = ok(await registrarIdentidadesLid(entrada([{ telefono: PN_A, lid: LID_A }]), deps));

    expect(r).toEqual({ aplicados: 0 });
  });
});
