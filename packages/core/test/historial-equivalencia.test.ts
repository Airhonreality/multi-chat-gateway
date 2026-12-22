import { describe, expect, it } from "vitest";
import type { HistoryEventV2 } from "@agency/contracts";
import {
  channelIdentityId,
  cerrarLoteHistorial,
  colocarEnOrden,
  ingestHistoryEvent,
  ultimoInstanteContable,
  type MensajeContable,
} from "../src";
import { asignarSeqsCronologicos, instanteDeOrden, type MensajeOrdenable } from "../src/pipeline/orden-historial";
import { CHANNEL, FixedClock, ORG, SequentialIds, T0, emptyPorts, newConversation } from "./fakes";

/*
 * Equivalencia del orden de historial (D97, D111, D112). Para entradas aleatorias (orden ascendente, descendente y
 * mezclado; duplicados; avisos de sistema; mensajes en 1970 fuera de rango; salientes), el resultado de la ingesta
 * seguida del cierre de lote debe ser idéntico a un algoritmo de referencia que aplica la colocación por evento
 * (colocarEnOrden, la de antes) y después el orden canónico del cierre. Mismo seq por mensaje, mismo lastSeq y mismo
 * last_message_at.
 */

const JID = "34600000777";
const HORA = 3_600_000;

interface Entrada {
  pmid: string;
  horas: number;
  direccion: "inbound" | "outbound";
  tipo: "text" | "system";
  fueraDeRango: boolean;
}

/** Generador determinista (mulberry32): los casos son reproducibles por semilla. */
function generador(semilla: number): () => number {
  let a = semilla >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Casos: 0 = ascendente, 1 = descendente, 2 = mezclado. Horas en rejilla de 1 h: hay empates de instante a propósito. */
function casoAleatorio(semilla: number): HistoryEventV2[] {
  const r = generador(semilla);
  const n = 1 + Math.floor(r() * 25);
  const modo = semilla % 3;
  const entradas: Entrada[] = [];
  for (let i = 0; i < n; i++) {
    entradas.push({
      pmid: `P${String(i).padStart(3, "0")}`,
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
  // Llegada: cada entrada se emite una vez y, con probabilidad 0.15, se repite (duplicado, mismo id de WhatsApp).
  const eventos: HistoryEventV2[] = [];
  for (const e of entradas) {
    eventos.push(evento(e));
    if (r() < 0.15) eventos.push(evento(e));
  }
  return eventos;
}

function evento(e: Entrada): HistoryEventV2 {
  const ms = e.fueraDeRango ? 0 : T0.getTime() + e.horas * HORA;
  return {
    schemaVersion: 2,
    organizationId: ORG,
    channelId: CHANNEL,
    provider: "baileys-gateway",
    providerMessageId: e.pmid,
    chatJid: JID,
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

/**
 * Algoritmo de referencia: la colocación por evento de antes (colocarEnOrden sobre los posteriores del chat) y, al
 * cerrar el lote, el orden canónico. Devuelve el seq de cada mensaje por id de WhatsApp, el lastSeq y la hora del
 * último mensaje contable.
 */
function referencia(eventos: HistoryEventV2[]) {
  const vistos = new Set<string>();
  const tabla: Array<MensajeOrdenable & MensajeContable & { seq: number }> = [];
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
    const posteriores = tabla.filter((m) => instanteDeOrden(m).getTime() >= instanteDeOrden(nuevo).getTime());
    for (const a of colocarEnOrden(nuevo, posteriores)) tabla.find((m) => m.id === a.id)!.seq = a.seq;
  }
  for (const a of asignarSeqsCronologicos(tabla)) tabla.find((m) => m.id === a.id)!.seq = a.seq;
  return {
    seqPorPmid: new Map(tabla.map((m) => [m.providerMessageId, m.seq])),
    lastSeq: tabla.length,
    lastMessageAt: ultimoInstanteContable(tabla),
  };
}

async function ejecutarPipeline(eventos: HistoryEventV2[]) {
  const ports = emptyPorts();
  const conv = newConversation({
    identityId: channelIdentityId(ORG, JID),
    lastSeq: 0,
    automode: "HUMAN",
    version: 0,
  });
  await ports.conversations.save(conv);
  const deps = { ...ports, clock: new FixedClock(T0), ids: new SequentialIds() };
  for (const event of eventos) {
    const res = await ingestHistoryEvent({ event, organizationId: ORG, channelId: CHANNEL, signatureVerified: true }, deps);
    expect(res.ok).toBe(true);
  }
  // Cierre del lote: fija el orden canónico y la hora del último mensaje (etapa g, D97).
  const cierre = await cerrarLoteHistorial({ organizationId: ORG, conversationIds: [conv.id] }, deps);
  expect(cierre.ok && cierre.value.fallidos).toBe(0);
  const mensajes = await ports.messages.findByConversation(conv.id, ORG);
  const final = await ports.conversations.findById(conv.id, ORG);
  return { mensajes, lastSeq: final!.lastSeq, lastMessageAt: final!.lastMessageAt };
}

describe("equivalencia del orden de historial: ingesta + cierre frente a la referencia", () => {
  const CASOS = 200;
  for (let semilla = 1; semilla <= CASOS; semilla++) {
    it(`caso ${semilla} (${["ascendente", "descendente", "mezclado"][semilla % 3]})`, async () => {
      const eventos = casoAleatorio(semilla);
      const ref = referencia(eventos);
      const real = await ejecutarPipeline(eventos);

      expect(real.mensajes.length).toBe(ref.seqPorPmid.size);
      for (const m of real.mensajes) {
        expect(m.seq, `seq de ${m.providerMessageId}`).toBe(ref.seqPorPmid.get(m.providerMessageId!));
      }
      expect(real.lastSeq).toBe(ref.lastSeq);
      expect(real.lastMessageAt?.getTime() ?? null).toBe(ref.lastMessageAt?.getTime() ?? null);
    });
  }
});
