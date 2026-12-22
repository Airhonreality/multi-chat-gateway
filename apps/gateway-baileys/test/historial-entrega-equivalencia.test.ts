import { randomUUID } from "node:crypto";
import type { WAMessage } from "@whiskeysockets/baileys";
import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import type { HistoryEventV2 } from "@agency/contracts";
import { channelIdentityId, cerrarLoteHistorial, colocarEnOrden, ingestHistoryEvent, ultimoInstanteContable, type MensajeContable } from "@agency/core";
import {
  channels,
  contactIdentities,
  contacts,
  conversations,
  createRepositories,
  crearUnidadDeTrabajo,
  type DbClient,
  messages,
  migrateDatabase,
  openDatabase,
  organizations,
} from "@agency/db";
import { BASE_SEGUNDOS_PRUEBA, CHANNEL, CONTACT, ORG, makeHarness, syncBatch, waMessage } from "./helpers";

/*
 * Equivalencia de la entrega ordenada (D142) sobre SQL real. Los eventos salen del servicio de historial del gateway (las
 * páginas llegan hacia atrás, como en Baileys) y entran en la ingesta y el cierre de lote del núcleo sobre PGlite. El
 * resultado (seq de cada mensaje, último seq y última hora) debe ser idéntico al de la referencia, y el orden de llegada
 * al núcleo debe ser ascendente. Con tope por chat, el orden ya no es total, pero la base debe seguir igual: el orden
 * solo cambia el coste, no el resultado (D112).
 */

const T0 = new Date("2026-12-20T10:00:00Z");
const PAGINA = 50;
const TOTAL = 180;

function entrante(id: string, k: number): WAMessage {
  return waMessage({ id, seconds: BASE_SEGUNDOS_PRUEBA + k, message: { conversation: "hola" } });
}

/** Páginas hacia atrás: la primera es la más reciente y, dentro de cada página, el orden es descendente. */
function paginasDescendentes(total: number): WAMessage[][] {
  const paginas: WAMessage[][] = [];
  for (let hasta = total; hasta >= 1; hasta -= PAGINA) {
    const desde = Math.max(1, hasta - PAGINA + 1);
    const pagina: WAMessage[] = [];
    for (let k = hasta; k >= desde; k -= 1) pagina.push(entrante(`M${k}`, k));
    paginas.push(pagina);
  }
  return paginas;
}

/** Eventos que el gateway entrega al núcleo, en orden de llegada, tras recorrer el chat hacia atrás. */
async function eventosDelGateway(config: { stageMaxPerChat?: number } = {}): Promise<HistoryEventV2[]> {
  const h = makeHarness({ config });
  const paginas = paginasDescendentes(TOTAL);
  let indice = 0;
  h.net.fetchOlder.mockImplementation(async () => {
    const sid = `sid-${indice}`;
    const pagina = paginas[indice] ?? [];
    indice += 1;
    setImmediate(() => h.service.captureSync(syncBatch({ messages: pagina, onDemandSessionId: sid })));
    return sid;
  });
  h.service.anchorRealtime(entrante("ANCLA", TOTAL + 1));
  await h.service.drain();
  return h.core.posted.filter((e) => e.providerMessageId.startsWith("M"));
}

/** Referencia: colocación por evento (la de antes) y, al cerrar, el orden canónico y la hora del último mensaje. */
function referencia(eventos: HistoryEventV2[]) {
  const vistos = new Set<string>();
  const tabla: Array<{ id: string; occurredAt: Date; createdAt: Date; providerMessageId: string; origin: "history"; status: string; contentType: string; seq: number }> = [];
  let lastSeq = 0;
  for (const e of eventos) {
    if (vistos.has(e.providerMessageId)) continue;
    vistos.add(e.providerMessageId);
    lastSeq += 1;
    const occurredAt = new Date(e.occurredAt);
    const nuevo = {
      id: e.providerMessageId,
      occurredAt,
      createdAt: occurredAt,
      providerMessageId: e.providerMessageId,
      origin: "history" as const,
      status: e.direction === "outbound" ? "sent" : "received",
      contentType: e.content.type,
      seq: lastSeq,
    };
    tabla.push(nuevo);
    const posteriores = tabla.filter((m) => (m.occurredAt ?? m.createdAt).getTime() >= occurredAt.getTime());
    for (const a of colocarEnOrden(nuevo, posteriores)) tabla.find((m) => m.id === a.id)!.seq = a.seq;
  }
  const orden = [...tabla].sort(
    (a, b) =>
      (a.occurredAt ?? a.createdAt).getTime() - (b.occurredAt ?? b.createdAt).getTime() ||
      (a.providerMessageId < b.providerMessageId ? -1 : a.providerMessageId > b.providerMessageId ? 1 : 0) ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
  orden.forEach((m, i) => (m.seq = i + 1));
  const contables: MensajeContable[] = tabla.map((m) => ({ ...m }));
  return {
    seqPorPmid: new Map(tabla.map((m) => [m.providerMessageId, m.seq])),
    lastSeq: tabla.length,
    lastMessageAt: ultimoInstanteContable(contables),
  };
}

describe("equivalencia de la entrega ordenada del gateway sobre PGlite (D142)", () => {
  /** Base PGlite en memoria, migrada, con la organización, el canal y la conversación del chat del gateway. */
  async function nuevaBase(): Promise<{ client: DbClient; conversationId: string }> {
    const client = await openDatabase();
    await migrateDatabase(client);
    const db = client.db;
    await db.insert(organizations).values({ id: ORG, name: "Organización de prueba", timezone: "Europe/Madrid" });
    await db.insert(channels).values({
      id: CHANNEL,
      organizationId: ORG,
      provider: "simulated",
      displayName: "Canal de prueba",
      externalAccountId: randomUUID(),
      status: "active",
      capabilities: {},
    });
    const [contacto] = await db.insert(contacts).values({ organizationId: ORG, displayName: "Cliente" }).returning({ id: contacts.id });
    await db.insert(contactIdentities).values({ organizationId: ORG, contactId: contacto!.id, channelId: CHANNEL, externalId: CONTACT });
    const [conv] = await db
      .insert(conversations)
      .values({
        organizationId: ORG,
        channelId: CHANNEL,
        contactId: contacto!.id,
        identityId: channelIdentityId(ORG, CONTACT),
        automode: "AI_ON",
        version: 0,
      })
      .returning({ id: conversations.id });
    return { client, conversationId: conv!.id };
  }

  function depsDe(client: DbClient) {
    const ids = { next: () => randomUUID() };
    const repos = createRepositories(client.db, ids);
    return {
      conversations: repos.conversations,
      messages: repos.messages,
      contacts: repos.contacts,
      uow: crearUnidadDeTrabajo(client, ids),
      clock: { now: () => T0 },
      ids,
    };
  }

  /** Ingesta y cierre por lotes de 100 (el tamaño del POST del gateway), como lo hace la ruta de la web; luego compara. */
  async function ingerirYComparar(client: DbClient, conversationId: string, eventos: HistoryEventV2[]): Promise<void> {
    const deps = depsDe(client);
    for (let i = 0; i < eventos.length; i += 100) {
      for (const event of eventos.slice(i, i + 100)) {
        const r = await ingestHistoryEvent({ event, organizationId: ORG, channelId: CHANNEL, signatureVerified: true }, deps);
        expect(r.ok).toBe(true);
      }
      const cierre = await cerrarLoteHistorial({ organizationId: ORG, conversationIds: [conversationId] }, deps);
      expect(cierre.ok && cierre.value.fallidos).toBe(0);
    }
    const ref = referencia(eventos);
    const filas = await client.db
      .select({ providerMessageId: messages.providerMessageId, seq: messages.seq })
      .from(messages)
      .where(eq(messages.conversationId, conversationId));
    expect(filas.length).toBe(ref.seqPorPmid.size);
    for (const fila of filas) {
      expect(fila.seq, `seq de ${fila.providerMessageId}`).toBe(ref.seqPorPmid.get(fila.providerMessageId!));
    }
    const [conv] = await client.db
      .select({ lastSeq: conversations.lastSeq, lastMessageAt: conversations.lastMessageAt })
      .from(conversations)
      .where(eq(conversations.id, conversationId));
    expect(conv!.lastSeq).toBe(ref.lastSeq);
    expect(conv!.lastMessageAt?.getTime() ?? null).toBe(ref.lastMessageAt?.getTime() ?? null);
  }

  it("con la entrega ordenada, el orden de llegada es ascendente y la base coincide con la referencia", async () => {
    const eventos = await eventosDelGateway();
    const numeros = eventos.map((e) => Number(e.providerMessageId.slice(1)));
    expect(numeros).toEqual(Array.from({ length: TOTAL }, (_, i) => i + 1));

    const { client, conversationId } = await nuevaBase();
    try {
      await ingerirYComparar(client, conversationId, eventos);
    } finally {
      await client.close();
    }
  }, 180_000);

  it("con tope por chat (entrega por bloques) la base sigue igual a la referencia: el orden cambia el coste, no el resultado", async () => {
    const eventos = await eventosDelGateway({ stageMaxPerChat: 30 });
    expect(new Set(eventos.map((e) => e.providerMessageId)).size).toBe(TOTAL);

    const { client, conversationId } = await nuevaBase();
    try {
      await ingerirYComparar(client, conversationId, eventos);
    } finally {
      await client.close();
    }
  }, 180_000);
});
