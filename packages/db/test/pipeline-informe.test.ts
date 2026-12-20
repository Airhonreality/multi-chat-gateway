import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { channelIdentityId, esNombreReal } from "@agency/core";
import { type DbClient } from "../src/connection";
import { leerContadoresBase } from "../src/pipeline-informe";
import * as schema from "../src/schema";
import { type ConversationFixture, createConversation, openMigrated } from "./helpers";

const SIN_CONTADORES = {
  paresDuplicados: 0,
  lidSinNumero: 0,
  sinNombreSinNumero: 0,
  statusBroadcast: { conversaciones: 0, mensajes: 0 },
};

/* Contadores del informe calculados con COUNT al leer (D60) sobre la base (C7 con D83, I-N2). */
describe("leerContadoresBase: pares de contacto y conversación del mismo número (C7, D83)", () => {
  let client: DbClient;
  let f: ConversationFixture;

  beforeEach(async () => {
    client = await openMigrated();
    f = await createConversation(client);
  });

  afterEach(async () => {
    await client.close();
  });

  /** Contacto de la organización de la prueba. Sin número o con un E.164. */
  async function contacto(displayName: string, phoneE164: string | null = null): Promise<string> {
    const [fila] = await client.db
      .insert(schema.contacts)
      .values({ organizationId: f.orgId, displayName, phoneE164 })
      .returning({ id: schema.contacts.id });
    return fila!.id;
  }

  /** Identidad externa (JID) de un contacto en el canal de la prueba. */
  async function identidad(contactId: string, externalId: string): Promise<void> {
    await client.db
      .insert(schema.contactIdentities)
      .values({ organizationId: f.orgId, contactId, channelId: f.channelId, externalId });
  }

  /** Conversación de un JID de WhatsApp (teléfono, @lid, grupo o estado) de un contacto. Devuelve su id. */
  async function conversacion(contactId: string | null, chatJid: string): Promise<string> {
    const [fila] = await client.db
      .insert(schema.conversations)
      .values({
        organizationId: f.orgId,
        channelId: f.channelId,
        contactId,
        identityId: channelIdentityId(f.orgId, chatJid),
        chatJid,
      })
      .returning({ id: schema.conversations.id });
    return fila!.id;
  }

  /** Mensajes entrantes 1..n de una conversación (seq contiguos). */
  async function mensajesDe(
    conversationId: string,
    cuantos: number,
    orgId: string = f.orgId,
    channelId: string = f.channelId,
  ): Promise<void> {
    for (let seq = 1; seq <= cuantos; seq += 1) {
      await client.db.insert(schema.messages).values({
        organizationId: orgId,
        conversationId,
        channelId,
        seq,
        direction: "inbound",
        authorType: "contact",
        contentType: "text",
        body: `m${seq}`,
        content: { type: "text", text: `m${seq}` },
        status: "received",
        origin: "realtime",
        clientRef: `${conversationId}-${seq}`,
        occurredAt: null,
        createdAt: new Date("2026-12-20T10:00:00.000Z"),
      });
    }
  }

  const leer = () => leerContadoresBase(client.db, f.orgId);

  it("la base de la prueba no tiene pares, @lid sin número ni nombres provisionales", async () => {
    expect(await leer()).toEqual(SIN_CONTADORES);
  });

  it("(a) un par contacto/conversación del mismo número cuenta una sola vez, aunque sus JID sean distintos", async () => {
    const ana = await contacto("Ana", "+573126314409");
    await conversacion(ana, "573126314409@s.whatsapp.net");
    await conversacion(ana, "123456789012345@lid");

    expect((await leer()).paresDuplicados).toBe(1);
  });

  it("(a) un número con una sola conversación, aunque su @lid tenga mapeo, no es un par", async () => {
    const ana = await contacto("Ana", "+573126314409");
    await identidad(ana, "123456789012345@lid");
    await conversacion(ana, "123456789012345@lid");

    expect(await leer()).toEqual(SIN_CONTADORES);
  });

  it("(a) dos contactos con el mismo número, uno por identidad, cuentan como un par", async () => {
    await contacto("Ana", "+573126314409");
    const otra = await contacto("Ana (otra ficha)");
    await identidad(otra, "573126314409@s.whatsapp.net");

    expect((await leer()).paresDuplicados).toBe(1);
  });

  it("un @lid sin contacto con número no tiene número resoluble y se cuenta aparte (límite de la medida)", async () => {
    const sinNumero = await contacto("Cliente sin número");
    await conversacion(sinNumero, "999999999999999@lid");

    expect(await leer()).toEqual({ ...SIN_CONTADORES, lidSinNumero: 1 });
  });

  it("un grupo no cuenta como número, aunque su contacto tenga teléfono", async () => {
    const ana = await contacto("Ana", "+573126314409");
    await conversacion(ana, "573126314409@s.whatsapp.net");
    await conversacion(ana, "120363000000000000@g.us");

    expect(await leer()).toEqual(SIN_CONTADORES);
  });

  it("(f) los contadores cambian al cambiar la base, sin reiniciar nada (COUNT al leer)", async () => {
    const ana = await contacto("Ana", "+573126314409");
    await conversacion(ana, "573126314409@s.whatsapp.net");
    expect((await leer()).paresDuplicados).toBe(0);

    await conversacion(ana, "123456789012345@lid");
    expect((await leer()).paresDuplicados).toBe(1);

    await client.db.delete(schema.conversations).where(eq(schema.conversations.chatJid, "123456789012345@lid"));
    expect((await leer()).paresDuplicados).toBe(0);
  });

  it("los pares de otra organización no cuentan", async () => {
    const otro = await createConversation(client);
    const ana = await client.db
      .insert(schema.contacts)
      .values({ organizationId: otro.orgId, displayName: "Ana", phoneE164: "+573126314409" })
      .returning({ id: schema.contacts.id });
    await client.db.insert(schema.conversations).values({
      organizationId: otro.orgId,
      channelId: otro.channelId,
      contactId: ana[0]!.id,
      identityId: channelIdentityId(otro.orgId, "573126314409@s.whatsapp.net"),
      chatJid: "573126314409@s.whatsapp.net",
    });
    await client.db.insert(schema.conversations).values({
      organizationId: otro.orgId,
      channelId: otro.channelId,
      contactId: ana[0]!.id,
      identityId: channelIdentityId(otro.orgId, "123456789012345@lid"),
      chatJid: "123456789012345@lid",
    });

    expect(await leer()).toEqual(SIN_CONTADORES);
  });

  it("(C7) los estados status@broadcast cuentan: conversaciones y sus mensajes, nada más (esperado 0)", async () => {
    const estados = await conversacion(null, "status@broadcast");
    await mensajesDe(estados, 3);
    const ana = await contacto("Ana", "+573126314409");
    const chat = await conversacion(ana, "573126314409@s.whatsapp.net");
    await mensajesDe(chat, 2);

    expect((await leer()).statusBroadcast).toEqual({ conversaciones: 1, mensajes: 3 });
  });

  it("(C7) un estado sin mensajes cuenta como conversación y no como par ni como @lid sin número", async () => {
    await conversacion(null, "status@broadcast");

    expect(await leer()).toEqual({ ...SIN_CONTADORES, statusBroadcast: { conversaciones: 1, mensajes: 0 } });
  });

  it("(C7) los estados de otra organización no cuentan", async () => {
    const otro = await createConversation(client);
    const [estados] = await client.db
      .insert(schema.conversations)
      .values({
        organizationId: otro.orgId,
        channelId: otro.channelId,
        contactId: null,
        identityId: channelIdentityId(otro.orgId, "status@broadcast"),
        chatJid: "status@broadcast",
      })
      .returning({ id: schema.conversations.id });
    await mensajesDe(estados!.id, 2, otro.orgId, otro.channelId);

    expect(await leer()).toEqual(SIN_CONTADORES);
  });
});

describe("leerContadoresBase: contacto sin nombre real y sin número (I-N2)", () => {
  let client: DbClient;
  let f: ConversationFixture;

  beforeEach(async () => {
    client = await openMigrated();
    f = await createConversation(client);
  });

  afterEach(async () => {
    await client.close();
  });

  async function contacto(displayName: string, phoneE164: string | null = null, conIdentidad?: string): Promise<string> {
    const [fila] = await client.db
      .insert(schema.contacts)
      .values({ organizationId: f.orgId, displayName, phoneE164 })
      .returning({ id: schema.contacts.id });
    if (conIdentidad !== undefined) {
      await client.db
        .insert(schema.contactIdentities)
        .values({ organizationId: f.orgId, contactId: fila!.id, channelId: f.channelId, externalId: conIdentidad });
    }
    return fila!.id;
  }

  it("(b) un contacto sin nombre real y sin número cuenta como '(sin nombre)'", async () => {
    await contacto("");
    expect((await leerContadoresBase(client.db, f.orgId)).sinNombreSinNumero).toBe(1);
  });

  it("(b) un contacto sin nombre real con número, o con nombre real sin número, no cuenta", async () => {
    await contacto("", "+573126314409");
    await contacto("Ana");
    expect((await leerContadoresBase(client.db, f.orgId)).sinNombreSinNumero).toBe(0);
  });

  it("(b) un contacto cuyo único número es una identidad @s.whatsapp.net tiene número y no cuenta", async () => {
    await contacto("", null, "573126314409@s.whatsapp.net");
    expect((await leerContadoresBase(client.db, f.orgId)).sinNombreSinNumero).toBe(0);
  });

  it("(b) la regla de nombre real en la base coincide con esNombreReal para todos los casos", async () => {
    const nombres = [
      "",
      "   ",
      "(sin nombre)",
      "@usuario",
      "573126314409",
      "+57 312 631 4409",
      "1234",
      "(57) 312-631",
      "Ana",
      "Ana (Oficina)",
      "123 Ana",
      "Carla 2",
      "x@lid",
      "y@g.us",
      "z@s.whatsapp.net",
      "  Carla  ",
      "+",
    ];
    for (const nombre of nombres) await contacto(nombre);

    const esperado = nombres.filter((nombre) => !esNombreReal(nombre)).length;
    expect((await leerContadoresBase(client.db, f.orgId)).sinNombreSinNumero).toBe(esperado);
  });
});
