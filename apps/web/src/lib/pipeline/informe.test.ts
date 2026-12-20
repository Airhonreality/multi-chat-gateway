import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, beforeAll, beforeEach, afterEach, describe, expect, it } from "vitest";
import { channelIdentityId, type ContadoresCola, type VentanaPasada } from "@agency/core";
import { type DbClient, channels, contacts, conversations, messages, migrateDatabase, openDatabase, organizations } from "@agency/db";
import { anadirIntervencion } from "./diario";
import { escribirInformePasada, producirInformePasada } from "./informe";

// Carpetas de prueba fuera del repo y de /tmp (regla del proyecto): ~/.cache/mcg-work/pipeline-web-test/.
const RAIZ = path.join(os.homedir(), ".cache", "mcg-work", "pipeline-web-test");
const AHORA = new Date("2026-12-20T11:30:00.000Z");
const VENTANA: VentanaPasada = { inicio: "2026-12-20T10:00:00.000Z", fin: "2026-12-20T13:00:00.000Z" };
const COLA_LIMPIA: ContadoresCola = {
  colaDead: 0,
  colaDeadPorTipo: { message: 0, media: 0, backfill_chat: 0 },
  fallosTelefono: 0,
  fallosInfraestructura: 0,
};

let raiz = "";

beforeAll(() => {
  fs.mkdirSync(RAIZ, { recursive: true });
  raiz = fs.mkdtempSync(path.join(RAIZ, "informe-"));
});

afterAll(() => {
  fs.rmSync(raiz, { recursive: true, force: true });
});

describe("producirInformePasada: informe de pasada con base, diario y cola (C7, C10, D60)", () => {
  let client: DbClient;
  let orgId: string;
  let channelId: string;
  let contador = 0;

  beforeEach(async () => {
    client = await openDatabase();
    await migrateDatabase(client);
    orgId = randomUUID();
    channelId = randomUUID();
    await client.db.insert(organizations).values({ id: orgId, name: "Prueba informe", timezone: "Europe/Madrid" });
    await client.db.insert(channels).values({
      id: channelId,
      organizationId: orgId,
      provider: "simulated",
      displayName: "Canal de prueba",
      externalAccountId: randomUUID(),
      status: "active",
      capabilities: {},
    });
  });

  afterEach(async () => {
    await client.close();
  });

  function carpeta(): string {
    contador += 1;
    const dir = path.join(raiz, `pasada-${contador}`);
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  async function ana(): Promise<string> {
    const [fila] = await client.db
      .insert(contacts)
      .values({ organizationId: orgId, displayName: "Ana", phoneE164: "+573126314409" })
      .returning({ id: contacts.id });
    return fila!.id;
  }

  async function conversacion(contactId: string, chatJid: string): Promise<void> {
    await client.db.insert(conversations).values({
      organizationId: orgId,
      channelId,
      contactId,
      identityId: channelIdentityId(orgId, chatJid),
      chatJid,
    });
  }

  const producir = (dir: string, cola: ContadoresCola = COLA_LIMPIA) =>
    producirInformePasada({ db: client.db, organizationId: orgId, carpeta: dir, ventana: VENTANA, cola: async () => cola, generado: AHORA });

  it("(e) una pasada automática, sin intervenciones registradas, da 0 y es válida", async () => {
    const informe = await producir(carpeta());

    expect(informe.intervenciones).toMatchObject({ total: 0, manuales: 0, valida: true });
  });

  it("(e) una intervención manual registrada en la pasada sube el contador y deja la pasada como no válida", async () => {
    const dir = carpeta();
    anadirIntervencion({ carpeta: dir, motivo: "retoque de la base", momento: new Date("2026-12-20T11:00:00.000Z") });

    const informe = await producir(dir);

    expect(informe.intervenciones).toMatchObject({ total: 1, manuales: 1, valida: false });
  });

  it("(a) un par contacto/conversación del mismo número cuenta una vez, y (f) el contador cambia con la base sin reiniciar", async () => {
    const dir = carpeta();
    const contactId = await ana();
    await conversacion(contactId, "573126314409@s.whatsapp.net");
    await conversacion(contactId, "123456789012345@lid");

    expect((await producir(dir)).c7.pares_duplicados).toBe(1);

    // Cambio de la base sin reiniciar nada: se borra la conversación @lid con SQL directo (web no depende de drizzle).
    if (client.driver !== "pglite") throw new Error("la prueba usa PGlite");
    await client.pg.query("delete from conversations where chat_jid = $1", ["123456789012345@lid"]);
    expect((await producir(dir)).c7.pares_duplicados).toBe(0);
  });

  it("(b) un contacto sin nombre real y sin número se cuenta en nombres (I-N2)", async () => {
    const [fila] = await client.db
      .insert(contacts)
      .values({ organizationId: orgId, displayName: "" })
      .returning({ id: contacts.id });
    expect(fila).toBeDefined();

    const informe = await producir(carpeta());

    expect(informe.nombres.sin_nombre_sin_numero).toBe(1);
  });

  it("(d) los elementos dead de la cola entran como errores graves, y (c) la infraestructura va aparte de los fallos del teléfono", async () => {
    const informe = await producir(carpeta(), {
      colaDead: 1,
      colaDeadPorTipo: { message: 0, media: 1, backfill_chat: 0 },
      fallosTelefono: 2,
      fallosInfraestructura: 1,
    });

    expect(informe.errores_graves.total).toBe(1);
    expect(informe.fallos).toEqual({ telefono: 2, infraestructura: 1 });
  });

  it("escribirInformePasada guarda informe-pasada-N.json con permisos 0600 y el mismo contenido", async () => {
    const dir = carpeta();
    const informe = await producir(dir);

    const archivo = escribirInformePasada({ carpeta: dir, numero: 1, informe });

    expect(path.basename(archivo)).toBe("informe-pasada-1.json");
    expect(fs.statSync(archivo).mode & 0o777).toBe(0o600);
    expect(JSON.parse(fs.readFileSync(archivo, "utf8"))).toEqual(informe);
  });

  it("(C7) un estado guardado como conversación se cuenta en c7.status_broadcast, con sus mensajes", async () => {
    const [estado] = await client.db
      .insert(conversations)
      .values({
        organizationId: orgId,
        channelId,
        contactId: null,
        identityId: channelIdentityId(orgId, "status@broadcast"),
        chatJid: "status@broadcast",
      })
      .returning({ id: conversations.id });
    for (const seq of [1, 2]) {
      await client.db.insert(messages).values({
        organizationId: orgId,
        conversationId: estado!.id,
        channelId,
        seq,
        direction: "inbound",
        authorType: "contact",
        contentType: "text",
        body: `estado ${seq}`,
        content: { type: "text", text: `estado ${seq}` },
        status: "received",
        origin: "realtime",
        clientRef: `${estado!.id}-${seq}`,
        occurredAt: null,
        createdAt: AHORA,
      });
    }

    const informe = await producir(carpeta());

    expect(informe.c7.status_broadcast).toEqual({ conversaciones: 1, mensajes: 2 });
  });

  it("un informe sin contactos ni conversaciones da cero en todos los contadores de base", async () => {
    const informe = await producir(carpeta());

    expect(informe.c7).toEqual({
      pares_duplicados: 0,
      lid_sin_numero: 0,
      status_broadcast: { conversaciones: 0, mensajes: 0 },
    });
    expect(informe.nombres.sin_nombre_sin_numero).toBe(0);
    expect(informe.version).toBe(1);
    expect(informe.generado).toBe(AHORA.toISOString());
  });
});
