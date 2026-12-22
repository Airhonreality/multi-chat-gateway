import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import type { HistoryEventV2 } from "@agency/contracts";
import {
  channelIdentityId,
  cerrarLoteHistorial,
  colocarEnOrden,
  ingestHistoryEvent,
  ultimoInstanteContable,
  type MensajeContable,
} from "@agency/core";
import { type DbClient } from "../src/connection";
import { crearUnidadDeTrabajo } from "../src/live-container";
import { TxHistoryMessages } from "../src/history-tx";
import { createRepositories } from "../src/repositories";
import * as schema from "../src/schema";
import { type ConversationFixture, createConversation, openMigrated } from "./helpers";

/*
 * Equivalencia del orden de historial sobre SQL real (PGlite): la ingesta y el cierre de lote de core, con los
 * repositorios de db, deben dejar el mismo seq y la misma hora del último mensaje que el algoritmo de referencia
 * (colocación por evento de antes y orden canónico al cerrar). También cubre la reasignación de seq por trozos.
 * La referencia y el generador son los mismos que test/historial-equivalencia.test.ts de core.
 */

const T0 = new Date("2026-12-20T10:00:00Z");
const HORA = 3_600_000;
const CASOS = 40;

interface Entrada {
  pmid: string;
  horas: number;
  direccion: "inbound" | "outbound";
  tipo: "text" | "system";
  fueraDeRango: boolean;
}

function generador(semilla: number): () => number {
  let a = semilla >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function casoAleatorio(semilla: number, f: ConversationFixture): HistoryEventV2[] {
  const r = generador(semilla);
  const n = 1 + Math.floor(r() * 25);
  const modo = semilla % 3;
  const entradas: Entrada[] = [];
  for (let i = 0; i < n; i++) {
    entradas.push({
      pmid: `D${semilla}-${String(i).padStart(3, "0")}`,
      horas: -Math.floor(r() * 12),
      direccion: r() < 0.2 ? "outbound" : "inbound",
      tipo: r() < 0.1 ? "system" : "text",
      fueraDeRango: r() < 0.03,
    });
  }
  if (modo === 0) entradas.sort((a, b) => a.horas - b.horas);
  if (modo === 1) entradas.sort((a, b) => b.horas - a.horas);
  if (modo === 2) {
    for (let i = entradas.length - 1; i > 0; i--) {
      const j = Math.floor(r() * (i + 1));
      [entradas[i], entradas[j]] = [entradas[j]!, entradas[i]!];
    }
  }
  const eventos: HistoryEventV2[] = [];
  for (const e of entradas) {
    eventos.push(evento(e, f));
    if (r() < 0.15) eventos.push(evento(e, f));
  }
  return eventos;
}

function evento(e: Entrada, f: ConversationFixture): HistoryEventV2 {
  const ms = e.fueraDeRango ? 0 : T0.getTime() + e.horas * HORA;
  return {
    schemaVersion: 2,
    organizationId: f.orgId,
    channelId: f.channelId,
    provider: "baileys-gateway",
    providerMessageId: e.pmid,
    chatJid: f.externalId,
    chatKind: "individual",
    chatDisplayName: null,
    direction: e.direccion,
    senderJid: null,
    senderDisplayName: null,
    occurredAt: new Date(ms).toISOString(),
    quotedProviderMessageId: null,
    editedAt: null,
    deletedAt: null,
    content: e.tipo === "system" ? { type: "system", text: "aviso" } : { type: "text", text: `texto ${e.pmid}` },
    origin: "history",
  };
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

describe("equivalencia del orden de historial sobre PGlite", () => {
  let client: DbClient;
  beforeAll(async () => {
    client = await openMigrated();
  });
  afterAll(async () => {
    await client.close();
  });

  function depsDe() {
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

  for (let semilla = 1; semilla <= CASOS; semilla++) {
    it(`caso ${semilla} (${["ascendente", "descendente", "mezclado"][semilla % 3]}): ingesta y cierre por lotes de 7`, async () => {
      const f = await createConversation(client);
      const deps = depsDe();
      const eventos = casoAleatorio(semilla, f);
      for (let i = 0; i < eventos.length; i += 7) {
        for (const event of eventos.slice(i, i + 7)) {
          const r = await ingestHistoryEvent(
            { event, organizationId: f.orgId, channelId: f.channelId, signatureVerified: true },
            deps,
          );
          expect(r.ok).toBe(true);
        }
        const cierre = await cerrarLoteHistorial({ organizationId: f.orgId, conversationIds: [f.conversationId] }, deps);
        expect(cierre.ok && cierre.value.fallidos).toBe(0);
      }

      const ref = referencia(eventos);
      const filas = await client.db
        .select({ providerMessageId: schema.messages.providerMessageId, seq: schema.messages.seq })
        .from(schema.messages)
        .where(eq(schema.messages.conversationId, f.conversationId));
      expect(filas.length).toBe(ref.seqPorPmid.size);
      for (const fila of filas) {
        expect(fila.seq, `seq de ${fila.providerMessageId}`).toBe(ref.seqPorPmid.get(fila.providerMessageId!));
      }
      const [conv] = await client.db
        .select({ lastSeq: schema.conversations.lastSeq, lastMessageAt: schema.conversations.lastMessageAt })
        .from(schema.conversations)
        .where(eq(schema.conversations.id, f.conversationId));
      expect(conv!.lastSeq).toBe(ref.lastSeq);
      expect(conv!.lastMessageAt?.getTime() ?? null).toBe(ref.lastMessageAt?.getTime() ?? null);
    });
  }

  it("reasigna seq de 1.200 mensajes invertidos (dos trozos, sin chocar con el índice único)", async () => {
    const f = await createConversation(client);
    const N = 1200;
    const ids: string[] = [];
    for (let inicio = 0; inicio < N; inicio += 300) {
      const lote = [];
      for (let i = inicio; i < Math.min(N, inicio + 300); i++) {
        const id = randomUUID();
        ids.push(id);
        lote.push({
          id,
          organizationId: f.orgId,
          conversationId: f.conversationId,
          channelId: f.channelId,
          seq: i + 1,
          direction: "inbound" as const,
          authorType: "contact" as const,
          contentType: "text" as const,
          body: `m${i + 1}`,
          content: { type: "text", text: `m${i + 1}` },
          status: "received" as const,
          providerMessageId: `R-${i + 1}`,
          clientRef: `R-${i + 1}`,
          origin: "history" as const,
          createdAt: new Date(T0.getTime() + i * 60_000),
          occurredAt: new Date(T0.getTime() + i * 60_000),
        });
      }
      await client.db.insert(schema.messages).values(lote);
    }

    const repo = new TxHistoryMessages(client.db);
    // Mensaje i (seq i+1) pasa a seq N-i: permutación completa, cada valor nuevo ocupado antes por otro mensaje.
    await repo.assignSeqs(f.conversationId, f.orgId, ids.map((id, i) => ({ id, seq: N - i })));

    const filas = await client.db
      .select({ id: schema.messages.id, seq: schema.messages.seq })
      .from(schema.messages)
      .where(eq(schema.messages.conversationId, f.conversationId));
    const seqPorId = new Map(filas.map((x) => [x.id, x.seq]));
    expect(filas.length).toBe(N);
    ids.forEach((id, i) => expect(seqPorId.get(id)).toBe(N - i));
  });

  it("rechaza reasignar un mensaje que no pertenece a la conversación", async () => {
    const f = await createConversation(client);
    const otra = await createConversation(client);
    const [ajeno] = await client.db
      .insert(schema.messages)
      .values({
        organizationId: otra.orgId,
        conversationId: otra.conversationId,
        channelId: otra.channelId,
        seq: 1,
        direction: "inbound",
        authorType: "contact",
        contentType: "text",
        body: "ajeno",
        clientRef: "ajeno",
        content: { type: "text", text: "ajeno" },
        status: "received",
        origin: "history",
        createdAt: T0,
        occurredAt: T0,
      })
      .returning({ id: schema.messages.id });
    const repo = new TxHistoryMessages(client.db);
    await expect(repo.assignSeqs(f.conversationId, f.orgId, [{ id: ajeno!.id, seq: 1 }])).rejects.toThrow(/no pertenece/);
  });
});
