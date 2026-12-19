import { randomBytes, randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  channels,
  contactIdentities,
  contacts,
  conversations,
  createLiveContainer,
  openDatabase,
  organizations,
  parseMasterKey,
  type LiveContainer,
} from "@agency/db";
import { exportarNombresGateway, leerExportNombres, type FilaNombreGateway } from "./export-gateway";
import { normalizarNombres } from "./normalizar-nombres";

const CLAVE = "clave-de-prueba-de-16-o-mas";

describe("normalizar nombres provisionales en la base", () => {
  let cliente: Awaited<ReturnType<typeof openDatabase>>;
  let container: LiveContainer;
  let orgId: string;
  let channelId: string;

  beforeEach(async () => {
    cliente = await openDatabase();
    container = await createLiveContainer({
      pglite: cliente,
      masterKey: parseMasterKey(randomBytes(32).toString("base64")),
      realMode: true,
    });
    orgId = randomUUID();
    channelId = randomUUID();
    await cliente.db.insert(organizations).values({ id: orgId, name: "HG", timezone: "Europe/Madrid" });
    await cliente.db.insert(channels).values({
      id: channelId,
      organizationId: orgId,
      provider: "baileys-gateway",
      displayName: "Canal de prueba",
      externalAccountId: randomUUID(),
      status: "active",
      capabilities: {},
    });
  }, 60_000);

  afterEach(async () => {
    await container.close();
  }, 60_000);

  async function contacto(nombre: string, opciones: { telefono?: string; lid?: string } = {}): Promise<string> {
    const id = randomUUID();
    await cliente.db.insert(contacts).values({
      id,
      organizationId: orgId,
      displayName: nombre,
      phoneE164: opciones.telefono ?? null,
    });
    if (opciones.lid) {
      await cliente.db.insert(contactIdentities).values({ organizationId: orgId, contactId: id, channelId, externalId: opciones.lid });
    }
    return id;
  }

  async function chat(chatJid: string, nombre: string | null, contactId: string | null): Promise<string> {
    const id = randomUUID();
    await cliente.db.insert(conversations).values({
      id,
      organizationId: orgId,
      channelId,
      contactId,
      chatJid,
      chatKind: chatJid.endsWith("@g.us") ? "group" : "individual",
      chatDisplayName: nombre,
    });
    return id;
  }

  async function nombreDeContacto(id: string): Promise<string> {
    const r = await cliente.pg.query<{ n: string }>(`select display_name as n from contacts where id = $1`, [id]);
    return r.rows[0]!.n;
  }

  async function nombreDeChat(id: string): Promise<string | null> {
    const r = await cliente.pg.query<{ n: string | null }>(`select chat_display_name as n from conversations where id = $1`, [id]);
    return r.rows[0]!.n;
  }

  async function fotografia(): Promise<unknown> {
    const c = await cliente.pg.query(`select id, display_name from contacts order by id`);
    const v = await cliente.pg.query(`select id, chat_display_name from conversations order by id`);
    return { contactos: c.rows, chats: v.rows };
  }

  function nombresDelGateway(filas: FilaNombreGateway[]): Map<string, string> {
    return leerExportNombres(exportarNombresGateway(filas, CLAVE).texto).nombres;
  }

  it("un handle o '(sin nombre)' sin nombre real en el gateway queda vacío", async () => {
    const handle = await contacto("@ana.handle", { telefono: "+573000000001" });
    const sinNombre = await contacto("(sin nombre)", { telefono: "+573000000002" });

    const informe = await normalizarNombres(cliente.pg, { aplicar: true, nombresGateway: new Map(), clave: CLAVE });

    expect(await nombreDeContacto(handle)).toBe("");
    expect(await nombreDeContacto(sinNombre)).toBe("");
    expect(informe.contactos.aVaciar).toBe(2);
  });

  it("un nombre real se conserva aunque el gateway tenga otro", async () => {
    const ana = await contacto("Ana García", { telefono: "+573000000003" });
    const nombres = nombresDelGateway([{ jid: "573000000003@s.whatsapp.net", name: "Ana G. (agenda)", source: "address_book" }]);

    await normalizarNombres(cliente.pg, { aplicar: true, nombresGateway: nombres, clave: CLAVE });

    expect(await nombreDeContacto(ana)).toBe("Ana García");
  });

  it("un nombre provisional toma el real del gateway por teléfono o por alias @lid", async () => {
    const handle = await contacto("@ana.handle", { telefono: "+573000000004" });
    const porLid = await contacto("(sin nombre)", { lid: "100200300400@lid" });
    const nombres = nombresDelGateway([
      { jid: "573000000004@s.whatsapp.net", name: "Ana Pushname", source: "push_name" },
      { jid: "100200300400@lid", name: "Luis Lid", source: "address_book" },
    ]);

    const informe = await normalizarNombres(cliente.pg, { aplicar: true, nombresGateway: nombres, clave: CLAVE });

    expect(await nombreDeContacto(handle)).toBe("Ana Pushname");
    expect(await nombreDeContacto(porLid)).toBe("Luis Lid");
    expect(informe.contactos.aCompletarDesdeGateway).toBe(2);
  });

  it("un chat con handle toma el real del gateway o queda sin nombre; un nombre real se conserva", async () => {
    const handle = await contacto("@ana.handle", { telefono: "+573000000004" });
    const chatDelContacto = await chat("573000000004@s.whatsapp.net", "@ana.handle", handle);
    const chatSinNombre = await chat("573000000005@s.whatsapp.net", "@otro.handle", null);
    const grupo = await chat("120363000000000001@g.us", "Grupo Real", null);
    const nombres = nombresDelGateway([
      { jid: "573000000004@s.whatsapp.net", name: "Ana Pushname", source: "push_name" },
      { jid: "120363000000000001@g.us", name: "Grupo del gateway", source: "address_book" },
    ]);

    const informe = await normalizarNombres(cliente.pg, { aplicar: true, nombresGateway: nombres, clave: CLAVE });

    expect(await nombreDeChat(chatDelContacto)).toBe("Ana Pushname");
    expect(await nombreDeChat(chatSinNombre)).toBeNull();
    expect(await nombreDeChat(grupo)).toBe("Grupo Real");
    expect(informe.chats).toMatchObject({ conNombre: 3, reales: 1, aAnular: 1, aCompletarDesdeGateway: 1 });
  });

  it("dry-run no escribe y reporta lo que haría", async () => {
    const handle = await contacto("@dry.handle", { telefono: "+573000000006" });
    await chat("573000000006@s.whatsapp.net", "@dry.handle", handle);
    const antes = await fotografia();

    const informe = await normalizarNombres(cliente.pg, { aplicar: false, nombresGateway: new Map(), clave: CLAVE });

    expect(informe.aplicado).toBe(false);
    expect(informe.contactos.aVaciar).toBe(1);
    expect(informe.chats.aAnular).toBe(1);
    expect(await fotografia()).toEqual(antes);
  });

  it("aplicar es idempotente: una segunda pasada no cambia nada", async () => {
    const handle = await contacto("@ana.handle", { telefono: "+573000000007" });
    await chat("573000000007@s.whatsapp.net", "@ana.handle", handle);

    await normalizarNombres(cliente.pg, { aplicar: true, nombresGateway: new Map(), clave: CLAVE });
    expect(await nombreDeContacto(handle)).toBe("");

    const segunda = await normalizarNombres(cliente.pg, { aplicar: true, nombresGateway: new Map(), clave: CLAVE });
    expect(segunda.contactos.aVaciar + segunda.contactos.aCompletarDesdeGateway).toBe(0);
    expect(segunda.chats.aAnular + segunda.chats.aCompletarDesdeGateway).toBe(0);
  });
});
