import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { DevSecretsPort, InProcessRealtime, conversationChannel, processInboundJob } from "@agency/mock";
import type { RealtimeEventV1, InboundEventV1 } from "@agency/contracts";
import { ingestInbound } from "@agency/core";
import type { IngestInboundOutput } from "@agency/core";
import { type DbClient } from "../src/connection";
import { createLiveContainer, type LiveContainer } from "../src/live-container";
import * as schema from "../src/schema";
import { createConversation, openMigrated, type ConversationFixture } from "./helpers";

/*
 * Colocación en vivo (R2, D111). La ingesta en vivo coloca cada mensaje en su posición cronológica, con la misma regla
 * que el historial (colocarMensajeEnOrden). Dos efectos verificables:
 *   (a) el seq de cada mensaje es el de la cronología, aunque llegue fuera de orden;
 *   (b) el aviso realtime del mensaje que llega fuera de orden es `message.reordered`, con el seq de cursor del chat, y el
 *       aviso de un mensaje en orden sigue siendo `message.created` con el mismo seq de siempre.
 */

const T0 = new Date("2026-12-20T10:00:00Z");

function iso(minuto: number): string {
  return new Date(T0.getTime() + minuto * 60_000).toISOString();
}

interface Entorno {
  client: DbClient;
  container: LiveContainer;
  fixture: ConversationFixture;
}

async function crearEntorno(): Promise<Entorno> {
  const client = await openMigrated();
  const container = await createLiveContainer({
    pglite: client,
    secrets: new DevSecretsPort(),
    clock: { now: () => T0 },
  });
  const fixture = await createConversation(client);
  return { client, container, fixture };
}

/** Evento de WhatsApp en vivo de un chat individual, con su hora de envío (minuto desde T0). */
function evento(entorno: Entorno, wa: string, minuto: number): InboundEventV1 {
  return {
    schemaVersion: 1,
    organizationId: entorno.fixture.orgId,
    channelId: entorno.fixture.channelId,
    provider: "baileys-gateway",
    providerEventId: `EV-${wa}`,
    providerMessageId: wa,
    externalContactId: "34644000044@s.whatsapp.net",
    contactDisplayName: "Cliente Fuera de Orden",
    occurredAt: iso(minuto),
    direction: "inbound",
    content: { type: "text", text: `Mensaje ${wa}` },
  } as InboundEventV1;
}

function ingerir(entorno: Entorno, event: InboundEventV1): Promise<ReturnType<typeof ingestInbound>> {
  const c = entorno.container;
  return ingestInbound(
    { event, organizationId: entorno.fixture.orgId, channelId: entorno.fixture.channelId, signatureVerified: true },
    {
      conversations: c.conversations,
      messages: c.messages,
      inboundEvents: c.inboundEvents,
      contacts: c.contacts,
      jobs: c.jobs,
      clock: c.clock,
      ids: c.ids,
      uow: c.uow,
    },
  );
}

async function seqPorMensaje(entorno: Entorno, conversationId: string): Promise<Record<string, number>> {
  const filas = await entorno.client.db
    .select({ wa: schema.messages.providerMessageId, seq: schema.messages.seq })
    .from(schema.messages)
    .where(eq(schema.messages.conversationId, conversationId));
  return Object.fromEntries(filas.map((f) => [f.wa ?? "(sin id)", f.seq]));
}

describe("colocación en vivo: el seq sigue la cronología aunque el mensaje llegue fuera de orden", () => {
  it("(a) tres mensajes llegan 30, 10, 20 min: seq 3, 1, 2 y solo los dos últimos son reordenados", async () => {
    const entorno = await crearEntorno();
    try {
      const primero = await ingerir(entorno, evento(entorno, "WA-30", 30));
      const segundo = await ingerir(entorno, evento(entorno, "WA-10", 10));
      const tercero = await ingerir(entorno, evento(entorno, "WA-20", 20));
      const salidas = [primero, segundo, tercero].map((r) => {
        if (!r.ok) throw new Error(r.error.code);
        return r.value as IngestInboundOutput;
      });
      expect(salidas.map((s) => s.reordered)).toEqual([false, true, true]);
      expect(salidas.map((s) => s.cursorSeq)).toEqual([1, 2, 3]);

      const seqs = await seqPorMensaje(entorno, salidas[0]!.conversationId!);
      expect(seqs).toEqual({ "WA-10": 1, "WA-20": 2, "WA-30": 3 });
    } finally {
      await entorno.client.close();
    }
  });

  it("(b) el aviso de un mensaje reordenado es message.reordered con el seq de cursor; uno en orden sigue siendo message.created", async () => {
    const entorno = await crearEntorno();
    try {
      const bus = new InProcessRealtime();
      // Mismas dependencias que la ruta de procesamiento de eventos (processInboundJob); el contenedor en vivo implementa
      // los puertos que usa esa función.
      const deps = { ...entorno.container, realtime: bus } as unknown as Parameters<typeof processInboundJob>[0];
      const procesar = (wa: string, minuto: number) =>
        processInboundJob(deps, { conversationKey: "k", event: evento(entorno, wa, minuto) });

      const base = await procesar("WA-30", 30);
      const conversationId = base.conversationId!;
      const avisos: RealtimeEventV1[] = [];
      bus.subscribe(conversationChannel(conversationId), (e) => avisos.push(e));

      await procesar("WA-10", 10);
      await procesar("WA-20", 20);
      await procesar("WA-40", 40);

      expect(avisos.map((a) => [a.type, a.seq])).toEqual([
        ["message.reordered", 2],
        ["message.reordered", 3],
        ["message.created", 4],
      ]);
      // El cursor del flujo nunca retrocede: cada aviso va por encima del anterior.
      const seqs = avisos.map((a) => a.seq ?? 0);
      expect([...seqs].sort((x, y) => x - y)).toEqual(seqs);
    } finally {
      await entorno.client.close();
    }
  });
});
