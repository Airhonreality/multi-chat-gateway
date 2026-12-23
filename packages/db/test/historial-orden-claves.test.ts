import { describe, expect, it } from "vitest";
import type { HistoryEventV2 } from "@agency/contracts";
import { ingestHistoryEvent, reorderConversationHistory } from "@agency/core";
import { drizzle } from "drizzle-orm/pglite";
import { type Db, type PgliteDbClient } from "../src/connection";
import { crearUnidadDeTrabajo } from "../src/live-container";
import { TxHistoryMessages } from "../src/history-tx";
import * as schema from "../src/schema";
import { createRepositories } from "../src/repositories";
import { type ConversationFixture, createConversation, openMigrated } from "./helpers";
import { randomUUID } from "node:crypto";

const T0 = new Date("2026-12-20T10:00:00Z");
/** Contenido grande: las claves de orden no lo llevan, así que su tamaño serializado tiene que ser una fracción pequeña. */
const CONTENIDO = "y".repeat(20_000);

function evento(f: ConversationFixture, providerMessageId: string, minutos: number): HistoryEventV2 {
  return {
    schemaVersion: 2,
    organizationId: f.orgId,
    channelId: f.channelId,
    provider: "baileys-gateway",
    providerMessageId,
    chatJid: f.externalId,
    chatKind: "individual",
    chatDisplayName: null,
    direction: "inbound",
    senderJid: null,
    senderDisplayName: null,
    occurredAt: new Date(T0.getTime() + minutos * 60_000).toISOString(),
    quotedProviderMessageId: null,
    editedAt: null,
    deletedAt: null,
    content: { type: "text", text: CONTENIDO },
    origin: "history",
  };
}

function depsDe(c: PgliteDbClient) {
  const ids = { next: () => randomUUID() };
  const repos = createRepositories(c.db, ids);
  return {
    conversations: repos.conversations,
    messages: repos.messages,
    contacts: repos.contacts,
    uow: crearUnidadDeTrabajo(c, ids),
    clock: { now: () => T0 },
    ids,
  };
}

describe("claves de orden del chat (cierre de lote, sin contenido)", () => {
  it("listOrderKeys devuelve solo las columnas de orden, en seq, y pesa una fracción del contenido", async () => {
    const c = await openMigrated();
    try {
      const f = await createConversation(c, { automode: "HUMAN" });
      const deps = depsDe(c);
      // 30 mensajes llegados del más reciente al más antiguo: cada uno se coloca delante del resto.
      for (let k = 30; k >= 1; k--) {
        await ingestHistoryEvent(
          { event: evento(f, `DB-${k}`, k), organizationId: f.orgId, channelId: f.channelId, signatureVerified: true },
          deps,
        );
      }
      const claves = await new TxHistoryMessages(c.db).listOrderKeys(f.conversationId, f.orgId);

      expect(claves).toHaveLength(30);
      expect(Object.keys(claves[0]!).sort()).toEqual(["createdAt", "id", "occurredAt", "providerMessageId", "seq"]);
      const seqs = claves.map((x) => x.seq);
      expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
      // Con el contenido serían ~600 KB (30 × 20 KB); solo las claves quedan muy por debajo.
      expect(JSON.stringify(claves).length).toBeLessThan(30_000);
    } finally {
      await c.close();
    }
  });

  it("el cierre reconstruye el orden usando esas claves tras desordenar los seq", async () => {
    const c = await openMigrated();
    try {
      const f = await createConversation(c, { automode: "HUMAN" });
      const deps = depsDe(c);
      for (const [pmid, minutos] of [["DB-A", 1], ["DB-B", 2], ["DB-C", 3]] as const) {
        await ingestHistoryEvent(
          { event: evento(f, pmid, minutos), organizationId: f.orgId, channelId: f.channelId, signatureVerified: true },
          deps,
        );
      }
      const historial = new TxHistoryMessages(c.db);
      const porPmid = new Map((await historial.listOrderKeys(f.conversationId, f.orgId)).map((x) => [x.providerMessageId, x]));
      // Estado heredado con el orden de llegada invertido: se intercambian los seq de A y C.
      await historial.assignSeqs(f.conversationId, f.orgId, [
        { id: porPmid.get("DB-A")!.id, seq: porPmid.get("DB-C")!.seq },
        { id: porPmid.get("DB-C")!.id, seq: porPmid.get("DB-A")!.seq },
      ]);

      const res = await reorderConversationHistory({ organizationId: f.orgId, conversationId: f.conversationId }, deps);

      expect(res.ok && res.value.reassigned).toBe(2);
      const despues = await historial.listOrderKeys(f.conversationId, f.orgId);
      expect(despues.map((x) => x.providerMessageId)).toEqual(["DB-A", "DB-B", "DB-C"]);
    } finally {
      await c.close();
    }
  });

  it("reasignar el orden de un chat grande usa un número fijo de sentencias, no una por mensaje", async () => {
    const c = await openMigrated();
    try {
      const f = await createConversation(c, { automode: "HUMAN" });
      const deps = depsDe(c);
      const N = 300;
      // Llegan en orden cronológico: cada mensaje va al final y la ingesta no reordena nada.
      for (let k = 1; k <= N; k++) {
        await ingestHistoryEvent(
          { event: evento(f, `BIG-${k}`, k), organizationId: f.orgId, channelId: f.channelId, signatureVerified: true },
          deps,
        );
      }
      // Contador de sentencias: el logger de Drizzle ve también las que van dentro de la transacción.
      let sentencias = 0;
      const db = drizzle(c.pg, { schema, logger: { logQuery: () => void sentencias++ } }) as unknown as Db;
      const historial = new TxHistoryMessages(db);
      const claves = await historial.listOrderKeys(f.conversationId, f.orgId);
      // Invertir todo el orden de golpe: N asignaciones.
      const invertidas = claves.map((x, i) => ({ id: x.id, seq: claves[claves.length - 1 - i]!.seq }));

      sentencias = 0;
      await historial.assignSeqs(f.conversationId, f.orgId, invertidas);

      expect(sentencias).toBeLessThanOrEqual(10);
      const despues = await historial.listOrderKeys(f.conversationId, f.orgId);
      expect(despues.map((x) => x.providerMessageId)).toEqual(claves.map((x) => x.providerMessageId).reverse());
    } finally {
      await c.close();
    }
  }, 120_000);
});
