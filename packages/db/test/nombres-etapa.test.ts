import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PgliteDbClient } from "../src/connection";
import { DrizzleContactRepository, DrizzleConversationRepository } from "../src/repositories";
import { type ConversationFixture, createConversation, openMigrated } from "./helpers";

/**
 * Etapa de nombres en la base (C5, D2, AC7): un nombre real no se sustituye por uno provisional en ningún orden de
 * llegada, y el contacto y el chat aplican la misma regla de nombre real.
 */

/** Valores que no son nombre real: handle, marca, JID, teléfono y número corto. */
const PROVISIONALES = ["@usuario", "(sin nombre)", "573126314409", "+57 312 631 4409", "573126314409@lid", "1234"];

describe("nombres en la base: un real no se sustituye por uno provisional (C5, AC7)", () => {
  let client: PgliteDbClient;
  let f: ConversationFixture;
  let contacts: DrizzleContactRepository;
  let conversations: DrizzleConversationRepository;

  beforeEach(async () => {
    client = await openMigrated();
    f = await createConversation(client);
    contacts = new DrizzleContactRepository(client.db);
    conversations = new DrizzleConversationRepository(client.db);
  });

  afterEach(async () => {
    await client.close();
  });

  function contacto(id: string, displayName: string) {
    const now = new Date("2026-12-18T10:00:00Z");
    return {
      id,
      organizationId: f.orgId,
      displayName,
      phoneE164: null,
      email: null,
      tags: [],
      stageId: null,
      projectId: null,
      segment: "lead" as const,
      notesPinned: null,
      createdAt: now,
      updatedAt: now,
    };
  }

  async function nombreContacto(id: string): Promise<string | undefined> {
    return (await contacts.findById(id, f.orgId))?.displayName;
  }

  async function nombreChat(): Promise<string | null> {
    return (await conversations.findById(f.conversationId, f.orgId))?.chatDisplayName ?? null;
  }

  async function guardarChat(nombre: string | null): Promise<void> {
    const actual = await conversations.findById(f.conversationId, f.orgId);
    if (!actual) throw new Error("conversación inexistente en la prueba");
    await conversations.save({ ...actual, chatDisplayName: nombre });
  }

  it.each(PROVISIONALES)("contacts.upsert: un real seguido de %s conserva el real", async (provisional) => {
    const id = randomUUID();
    await contacts.upsert(contacto(id, "Ana García"));
    await contacts.upsert(contacto(id, provisional));
    expect(await nombreContacto(id)).toBe("Ana García");
  });

  it("contacts.upsert: un provisional guardado antes (dato legado) se limpia al guardar el contacto sin nombre real", async () => {
    const id = randomUUID();
    await contacts.upsert(contacto(id, "Ana García"));
    // Estado heredado: un handle escrito por una versión anterior, sin pasar por el repositorio.
    await client.pg.query("update contacts set display_name = $1 where id = $2", ["@usuario", id]);
    await contacts.upsert(contacto(id, "(sin nombre)"));
    expect(await nombreContacto(id)).toBe("");
  });

  it.each(PROVISIONALES)("contacts.upsert: un provisional (%s) seguido de un real queda con el real", async (provisional) => {
    const id = randomUUID();
    await contacts.upsert(contacto(id, provisional));
    await contacts.upsert(contacto(id, "Ana García"));
    expect(await nombreContacto(id)).toBe("Ana García");
  });

  it("contacts.upsert: el real sobrevive a una secuencia de provisionales", async () => {
    const id = randomUUID();
    await contacts.upsert(contacto(id, "Ana García"));
    for (const provisional of PROVISIONALES) {
      await contacts.upsert(contacto(id, provisional));
    }
    expect(await nombreContacto(id)).toBe("Ana García");
  });

  it.each(PROVISIONALES)("conversations.save: un real seguido de %s conserva el real del chat", async (provisional) => {
    await guardarChat("Ana García");
    await guardarChat(provisional);
    expect(await nombreChat()).toBe("Ana García");
  });

  it.each(PROVISIONALES)("conversations.save: un provisional (%s) seguido de un real queda con el real del chat", async (provisional) => {
    await guardarChat(provisional);
    await guardarChat("Ana García");
    expect(await nombreChat()).toBe("Ana García");
  });

  it.each(PROVISIONALES)("el contacto y el chat no guardan %s como nombre (la misma regla)", async (valor) => {
    const id = randomUUID();
    await contacts.upsert(contacto(id, valor));
    await guardarChat(valor);
    expect(await nombreContacto(id)).toBe("");
    expect(await nombreChat()).toBeNull();
  });
});

/** Todas las ordenaciones de una lista. */
function permutaciones<T>(items: readonly T[]): T[][] {
  if (items.length <= 1) return [items.slice()];
  return items.flatMap((item, i) => permutaciones([...items.slice(0, i), ...items.slice(i + 1)]).map((resto) => [item, ...resto]));
}

describe("rango y marca persistidos: el resultado no depende del orden de llegada (DP2, unidad 2b)", () => {
  let client: PgliteDbClient;
  let contacts: DrizzleContactRepository;
  let conversations: DrizzleConversationRepository;

  beforeEach(async () => {
    client = await openMigrated();
    contacts = new DrizzleContactRepository(client.db);
    conversations = new DrizzleConversationRepository(client.db);
  });

  afterEach(async () => {
    await client.close();
  });

  /** Contacto con su nombre, su rango y su marca (rango y marca null = heredado sin rango). */
  function contactoCon(id: string, orgId: string, displayName: string, rango: number | null, marca: number | null) {
    const now = new Date("2026-12-18T10:00:00Z");
    return {
      id,
      organizationId: orgId,
      displayName,
      phoneE164: null,
      email: null,
      tags: [],
      stageId: null,
      projectId: null,
      segment: "lead" as const,
      notesPinned: null,
      createdAt: now,
      updatedAt: now,
      displayNameRango: rango,
      displayNameMarca: marca,
    };
  }

  async function nombreDelContacto(orgId: string, id: string): Promise<string | undefined> {
    return (await contacts.findById(id, orgId))?.displayName;
  }

  async function guardarChatCon(fx: ConversationFixture, nombre: string, rango: number, marca: number): Promise<void> {
    const actual = await conversations.findById(fx.conversationId, fx.orgId);
    if (!actual) throw new Error("conversación inexistente en la prueba");
    await conversations.save({ ...actual, chatDisplayName: nombre, chatDisplayNameRango: rango, chatDisplayNameMarca: marca });
  }

  async function chatDe(fx: ConversationFixture) {
    const c = await conversations.findById(fx.conversationId, fx.orgId);
    return { nombre: c?.chatDisplayName ?? null, rango: c?.chatDisplayNameRango ?? null, marca: c?.chatDisplayNameMarca ?? null };
  }

  it("contacto: [agenda, pushName] y [pushName, agenda] dan la agenda", async () => {
    const f1 = await createConversation(client);
    const f2 = await createConversation(client);
    const a = randomUUID();
    const b = randomUUID();
    await contacts.upsert(contactoCon(a, f1.orgId, "Ana García", 3, 1));
    await contacts.upsert(contactoCon(a, f1.orgId, "Ana", 1, 2));
    await contacts.upsert(contactoCon(b, f2.orgId, "Ana", 1, 2));
    await contacts.upsert(contactoCon(b, f2.orgId, "Ana García", 3, 1));

    expect(await nombreDelContacto(f1.orgId, a)).toBe("Ana García");
    expect(await nombreDelContacto(f2.orgId, b)).toBe("Ana García");
  });

  it("contacto: dos reales del mismo rango gana la marca más reciente en ambos órdenes", async () => {
    const f1 = await createConversation(client);
    const f2 = await createConversation(client);
    const a = randomUUID();
    const b = randomUUID();
    await contacts.upsert(contactoCon(a, f1.orgId, "Ana", 1, 10));
    await contacts.upsert(contactoCon(a, f1.orgId, "Ana Pérez", 1, 20));
    await contacts.upsert(contactoCon(b, f2.orgId, "Ana Pérez", 1, 20));
    await contacts.upsert(contactoCon(b, f2.orgId, "Ana", 1, 10));

    expect(await nombreDelContacto(f1.orgId, a)).toBe("Ana Pérez");
    expect(await nombreDelContacto(f2.orgId, b)).toBe("Ana Pérez");
  });

  it("contacto: un pushName (rango 1) con una agenda (rango 3) da la agenda en ambos órdenes", async () => {
    const f1 = await createConversation(client);
    const f2 = await createConversation(client);
    const a = randomUUID();
    const b = randomUUID();
    await contacts.upsert(contactoCon(a, f1.orgId, "Ana García", 3, 1));
    await contacts.upsert(contactoCon(a, f1.orgId, "Ana", 1, 500));
    await contacts.upsert(contactoCon(b, f2.orgId, "Ana", 1, 500));
    await contacts.upsert(contactoCon(b, f2.orgId, "Ana García", 3, 1));

    expect(await nombreDelContacto(f1.orgId, a)).toBe("Ana García");
    expect(await nombreDelContacto(f2.orgId, b)).toBe("Ana García");
  });

  it("contacto: las mismas tres observaciones en cualquier orden dan el mismo nombre", async () => {
    const f = await createConversation(client);
    const observaciones = [
      { nombre: "Ana", rango: 1, marca: 5 },
      { nombre: "Ana Pérez", rango: 1, marca: 9 },
      { nombre: "Ana García", rango: 3, marca: 2 },
    ];
    const resultados: (string | undefined)[] = [];
    for (const orden of permutaciones(observaciones)) {
      const id = randomUUID();
      for (const o of orden) await contacts.upsert(contactoCon(id, f.orgId, o.nombre, o.rango, o.marca));
      resultados.push(await nombreDelContacto(f.orgId, id));
    }
    expect(resultados).toEqual(Array(6).fill("Ana García"));
  });

  it("contacto: un heredado sin rango pierde contra un real con rango, en ambos órdenes", async () => {
    const f1 = await createConversation(client);
    const f2 = await createConversation(client);
    const a = randomUUID();
    const b = randomUUID();
    await contacts.upsert(contactoCon(a, f1.orgId, "Ana vieja", null, null));
    await contacts.upsert(contactoCon(a, f1.orgId, "Ana", 1, 5));
    await contacts.upsert(contactoCon(b, f2.orgId, "Ana", 1, 5));
    await contacts.upsert(contactoCon(b, f2.orgId, "Ana vieja", null, null));

    expect(await nombreDelContacto(f1.orgId, a)).toBe("Ana");
    expect(await nombreDelContacto(f2.orgId, b)).toBe("Ana");
  });

  it("contacto: mismo rango y marca: el texto mayor en orden de código gana en ambos órdenes", async () => {
    const f1 = await createConversation(client);
    const f2 = await createConversation(client);
    const a = randomUUID();
    const b = randomUUID();
    await contacts.upsert(contactoCon(a, f1.orgId, "Ana", 1, 5));
    await contacts.upsert(contactoCon(a, f1.orgId, "Ana García", 1, 5));
    await contacts.upsert(contactoCon(b, f2.orgId, "Ana García", 1, 5));
    await contacts.upsert(contactoCon(b, f2.orgId, "Ana", 1, 5));

    expect(await nombreDelContacto(f1.orgId, a)).toBe("Ana García");
    expect(await nombreDelContacto(f2.orgId, b)).toBe("Ana García");
  });

  it("chat: una agenda (3) gana a un nombre de chat (2) en ambos órdenes", async () => {
    const f1 = await createConversation(client);
    const f2 = await createConversation(client);
    await guardarChatCon(f1, "Ana García", 3, 1);
    await guardarChatCon(f1, "Ana chat", 2, 9);
    await guardarChatCon(f2, "Ana chat", 2, 9);
    await guardarChatCon(f2, "Ana García", 3, 1);

    expect((await chatDe(f1)).nombre).toBe("Ana García");
    expect((await chatDe(f2)).nombre).toBe("Ana García");
  });

  it("chat: dentro del mismo rango gana la marca más reciente en ambos órdenes", async () => {
    const f1 = await createConversation(client);
    const f2 = await createConversation(client);
    await guardarChatCon(f1, "Ana", 2, 10);
    await guardarChatCon(f1, "Ana Pérez", 2, 20);
    await guardarChatCon(f2, "Ana Pérez", 2, 20);
    await guardarChatCon(f2, "Ana", 2, 10);

    expect((await chatDe(f1)).nombre).toBe("Ana Pérez");
    expect((await chatDe(f2)).nombre).toBe("Ana Pérez");
  });

  it("chat: el nombre guarda su rango y la marca de su evento", async () => {
    const f = await createConversation(client);
    await guardarChatCon(f, "Ana chat", 2, 1234);

    expect(await chatDe(f)).toEqual({ nombre: "Ana chat", rango: 2, marca: 1234 });
  });
});
