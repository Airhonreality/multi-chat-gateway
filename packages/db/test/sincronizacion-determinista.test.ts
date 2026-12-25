import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { DevSecretsPort } from "@agency/mock";
import type { HistoryEventV2, InboundEventV1 } from "@agency/contracts";
import {
  channelIdentityId,
  cerrarLoteHistorial,
  compararBandeja,
  ingestHistoryEvent,
  ingestInbound,
} from "@agency/core";
import type { TxRepos, UnitOfWork } from "@agency/core";
import { type DbClient } from "../src/connection";
import { type LiveContainer, createLiveContainer } from "../src/live-container";
import * as schema from "../src/schema";
import { type ConversationFixture, createConversation, openMigrated } from "./helpers";

/*
 * Criterio C3 (docs/notas-siguiente-ronda.md, R1 a R3): para la misma entrada, el resultado de la sincronización no
 * depende de la forma de entrega. Entrada fija: 3 conversaciones (una @lid con alias de número), 16 mensajes entre texto
 * e imagen y horas fijas. Cada escenario se ejecuta sobre su propia base PGlite en memoria y se compara con una
 * referencia calculada directamente de la entrada.
 *
 * Camino en vivo: `ingestInbound` (core) con las dependencias del LiveContainer de packages/db, las mismas que pasa la
 * ruta del webhook (apps/web/.../baileys-gateway/route.ts). No pasa por HTTP ni por la firma HMAC del gateway.
 * Camino de historial: `ingestHistoryEvent` y `cerrarLoteHistorial` con las mismas dependencias que
 * apps/web/src/lib/history/wiring.ts. Los eventos de historial se construyen aquí con el contrato HistoryEventV2; el
 * mapeo WAMessage -> HistoryEventV2 del gateway no se ejecuta (vive en apps/gateway-baileys).
 *
 * Las pruebas marcadas "FALLO REAL" documentan un fallo que existe en el código de producción. No se corrige aquí.
 */

const T0 = new Date("2026-12-20T10:00:00Z");

type Chat = "C1" | "C2" | "C3";

/** Chats de la entrada. C2 es un @lid cuyo número (alias) llega en cada evento. */
const CHATS: Record<Chat, { externalId: string; alias: string | null; nombre: string }> = {
  C1: { externalId: "34611000001@s.whatsapp.net", alias: null, nombre: "Cliente Uno" },
  C2: { externalId: "104856227391045@lid", alias: "34622000002@s.whatsapp.net", nombre: "Cliente Dos" },
  C3: { externalId: "34633000003@s.whatsapp.net", alias: null, nombre: "Cliente Tres" },
};

interface Entrada {
  wa: string;
  chat: Chat;
  tipo: "text" | "image";
  /** Minutos desde T0. Todas las horas son distintas: el orden es total. */
  minuto: number;
}

/** Entrada fija, en orden cronológico. 16 mensajes: 6 de C1, 5 de C2 (@lid) y 5 de C3; 4 imágenes. */
const ENTRADAS: Entrada[] = [
  { wa: "WA-001", chat: "C1", tipo: "text", minuto: 0 },
  { wa: "WA-002", chat: "C2", tipo: "text", minuto: 3 },
  { wa: "WA-003", chat: "C1", tipo: "image", minuto: 7 },
  { wa: "WA-004", chat: "C3", tipo: "text", minuto: 9 },
  { wa: "WA-005", chat: "C2", tipo: "image", minuto: 12 },
  { wa: "WA-006", chat: "C1", tipo: "text", minuto: 15 },
  { wa: "WA-007", chat: "C3", tipo: "image", minuto: 16 },
  { wa: "WA-008", chat: "C2", tipo: "text", minuto: 20 },
  { wa: "WA-009", chat: "C1", tipo: "image", minuto: 22 },
  { wa: "WA-010", chat: "C3", tipo: "text", minuto: 25 },
  { wa: "WA-011", chat: "C2", tipo: "text", minuto: 31 },
  { wa: "WA-012", chat: "C1", tipo: "text", minuto: 33 },
  { wa: "WA-013", chat: "C3", tipo: "image", minuto: 40 },
  { wa: "WA-014", chat: "C2", tipo: "image", minuto: 44 },
  { wa: "WA-015", chat: "C1", tipo: "text", minuto: 50 },
  { wa: "WA-016", chat: "C3", tipo: "text", minuto: 57 },
];

/** Orden esperado de la bandeja: por la última actividad (minuto más alto), la más reciente primero. */
const BANDEJA_ESPERADA: Chat[] = (["C1", "C2", "C3"] as Chat[])
  .map((chat) => ({ chat, ultimo: Math.max(...ENTRADAS.filter((e) => e.chat === chat).map((e) => e.minuto)) }))
  .sort((a, b) => b.ultimo - a.ultimo)
  .map((x) => x.chat);

const CANTIDAD = ENTRADAS.length;

function iso(minuto: number): string {
  return new Date(T0.getTime() + minuto * 60_000).toISOString();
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

/** Permutación determinista (Fisher-Yates con semilla). */
function barajar<T>(lista: readonly T[], semilla: number): T[] {
  const r = generador(semilla);
  const salida = [...lista];
  for (let i = salida.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    [salida[i], salida[j]] = [salida[j]!, salida[i]!];
  }
  return salida;
}

function troceo<T>(lista: readonly T[], tamano: number): T[][] {
  const salida: T[][] = [];
  for (let i = 0; i < lista.length; i += tamano) salida.push(lista.slice(i, i + tamano));
  return salida;
}

/* ------------------------------------------------------------------ */
/*  Eventos de entrada                                                */
/* ------------------------------------------------------------------ */

function contenidoVivo(e: Entrada): InboundEventV1["content"] {
  if (e.tipo === "image") {
    return { type: "media", kind: "image", mediaRef: { url: `https://mmg.test/${e.wa}.jpg`, mimeType: "image/jpeg", fileSize: 2048 }, caption: null };
  }
  return { type: "text", text: `Mensaje ${e.wa}` };
}

function contenidoHistorial(orgId: string, e: Entrada): HistoryEventV2["content"] {
  if (e.tipo === "image") {
    const sha256 = createHash("sha256").update(`imagen ${e.wa}`).digest("hex");
    return {
      type: "media",
      media: {
        kind: "image",
        mimeType: "image/jpeg",
        fileName: null,
        fileSize: 2048,
        sha256,
        objectKey: `media/${orgId}/${sha256}`,
        voiceNote: false,
        unavailableReason: null,
        caption: null,
      },
    };
  }
  return { type: "text", text: `Mensaje ${e.wa}` };
}

function eventoVivo(ctx: Contexto, e: Entrada): InboundEventV1 {
  const c = CHATS[e.chat];
  return {
    schemaVersion: 1,
    organizationId: ctx.orgId,
    channelId: ctx.channelId,
    provider: "baileys-gateway",
    providerEventId: `EV-${e.wa}`,
    providerMessageId: e.wa,
    externalContactId: c.externalId,
    ...(c.alias ? { alternateContactId: c.alias } : {}),
    contactDisplayName: c.nombre,
    occurredAt: iso(e.minuto),
    direction: "inbound",
    content: contenidoVivo(e),
  } as InboundEventV1;
}

function eventoHistorial(ctx: Contexto, e: Entrada): HistoryEventV2 {
  const c = CHATS[e.chat];
  return {
    schemaVersion: 2,
    organizationId: ctx.orgId,
    channelId: ctx.channelId,
    provider: "baileys-gateway",
    providerMessageId: e.wa,
    chatJid: c.externalId,
    chatKind: "individual",
    chatDisplayName: c.nombre,
    ...(c.alias ? { chatAlternateJid: c.alias } : {}),
    direction: "inbound",
    senderJid: null,
    senderDisplayName: null,
    occurredAt: iso(e.minuto),
    quotedProviderMessageId: null,
    editedAt: null,
    deletedAt: null,
    content: contenidoHistorial(ctx.orgId, e),
    origin: "history",
  } as HistoryEventV2;
}

/* ------------------------------------------------------------------ */
/*  Contexto de cada escenario                                        */
/* ------------------------------------------------------------------ */

/** Fallo inyectado a mitad de una ingestión: la primera escritura del mensaje lanza y la transacción se deshace. */
interface Fallo {
  wa: string;
  hecho: boolean;
}

interface Contexto {
  client: DbClient;
  container: LiveContainer;
  orgId: string;
  channelId: string;
  /** Conversación de relleno que crea createConversation (no pertenece a la entrada). */
  fixture: ConversationFixture;
  /** Identidad de conversación de cada chat de la entrada -> etiqueta estable. */
  etiquetas: Map<string, Chat>;
  fallo: Fallo | null;
  reintentos: string[];
  /** Entregas que fallaron de forma definitiva (tras el reintento). Deben estar vacías. */
  errores: string[];
}

/** Envuelve el repositorio de mensajes de la transacción: su primer `save` del mensaje indicado lanza una vez. */
function uowConFallo(base: UnitOfWork<TxRepos>, fallo: Fallo): UnitOfWork<TxRepos> {
  return {
    run: (fn) =>
      base.run((tx) => {
        const original = tx.messages;
        const messages = Object.create(original) as TxRepos["messages"];
        messages.save = async (mensaje) => {
          if (!fallo.hecho && mensaje.providerMessageId === fallo.wa) {
            fallo.hecho = true;
            throw new Error("fallo simulado a mitad de la ingestión");
          }
          return original.save(mensaje);
        };
        return fn({ ...tx, messages });
      }),
  };
}

/** Mismas dependencias que pasan la ruta del webhook (ingestInbound) y el puerto de historial (wiring.ts). */
function depsDe(ctx: Contexto) {
  const c = ctx.container;
  return {
    conversations: c.conversations,
    messages: c.messages,
    inboundEvents: c.inboundEvents,
    contacts: c.contacts,
    jobs: c.jobs,
    clock: c.clock,
    ids: c.ids,
    uow: ctx.fallo ? uowConFallo(c.uow, ctx.fallo) : c.uow,
  };
}

async function crearContexto(client: DbClient, fallo: Fallo | null): Promise<Contexto> {
  const container = await createLiveContainer({
    pglite: client,
    secrets: new DevSecretsPort(),
    clock: { now: () => T0 },
  });
  const fixture = await createConversation(client);
  const orgId = fixture.orgId;
  const channelId = fixture.channelId;
  const etiquetas = new Map<string, Chat>();
  for (const chat of ["C1", "C2", "C3"] as Chat[]) {
    const ruta = CHATS[chat].alias ?? CHATS[chat].externalId;
    etiquetas.set(channelIdentityId(orgId, ruta), chat);
  }
  return { client, container, orgId, channelId, fixture, etiquetas, fallo, reintentos: [], errores: [] };
}

/* ------------------------------------------------------------------ */
/*  Ingestión de un paso                                              */
/* ------------------------------------------------------------------ */

/** Un fallo transitorio se reintenta una vez, como lo haría el gateway. Cada reintento queda registrado. */
async function conReintento<T>(ctx: Contexto, intento: () => Promise<T>): Promise<T> {
  try {
    return await intento();
  } catch (error) {
    ctx.reintentos.push(error instanceof Error ? error.message : String(error));
    return await intento();
  }
}

/**
 * Un error de ingestión no detiene el escenario: se registra en `errores` y la medición sigue, para que la prueba
 * "sin errores" falle con el dato concreto (fila y código) y las demás medidas sigan visibles.
 */
async function ingerirVivo(ctx: Contexto, e: Entrada): Promise<void> {
  try {
    const resultado = await conReintento(ctx, () =>
      ingestInbound(
        { event: eventoVivo(ctx, e), organizationId: ctx.orgId, channelId: ctx.channelId, signatureVerified: true },
        depsDe(ctx),
      ),
    );
    if (!resultado.ok) ctx.errores.push(`vivo ${e.wa}: ${resultado.error.code}`);
  } catch (error) {
    ctx.errores.push(`vivo ${e.wa}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** Ingiere un lote de historial y lo cierra (etapa g), como hace la ruta de lotes tras ingerir. */
async function ingerirLoteHistorial(ctx: Contexto, lote: Entrada[]): Promise<void> {
  const tocados: string[] = [];
  for (const e of lote) {
    try {
      const resultado = await conReintento(ctx, () =>
        ingestHistoryEvent(
          { event: eventoHistorial(ctx, e), organizationId: ctx.orgId, channelId: ctx.channelId, signatureVerified: true },
          depsDe(ctx),
        ),
      );
      if (!resultado.ok) ctx.errores.push(`historial ${e.wa}: ${resultado.error.code}`);
      else if (resultado.value.conversationId) tocados.push(resultado.value.conversationId);
    } catch (error) {
      ctx.errores.push(`historial ${e.wa}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  try {
    const cierre = await cerrarLoteHistorial({ organizationId: ctx.orgId, conversationIds: tocados }, depsDe(ctx));
    if (!cierre.ok || cierre.value.fallidos !== 0) ctx.errores.push("cierre de lote con fallos");
  } catch (error) {
    ctx.errores.push(`cierre de lote: ${error instanceof Error ? error.message : String(error)}`);
  }
}

type Paso = { tipo: "vivo"; e: Entrada } | { tipo: "historial"; lote: Entrada[] };

async function ejecutarPasos(ctx: Contexto, pasos: Paso[]): Promise<void> {
  for (const paso of pasos) {
    if (paso.tipo === "vivo") await ingerirVivo(ctx, paso.e);
    else await ingerirLoteHistorial(ctx, paso.lote);
  }
}

/* ------------------------------------------------------------------ */
/*  Escenarios                                                        */
/* ------------------------------------------------------------------ */

const LOTES = troceo(ENTRADAS, 5);
const vivo = (e: Entrada): Paso => ({ tipo: "vivo", e });
const historial = (lote: Entrada[]): Paso => ({ tipo: "historial", lote });

/** Número de entregas de un evento en vivo: 2 o 3, alternando (C). */
function vecesEntregado(e: Entrada): number {
  return ENTRADAS.indexOf(e) % 2 === 0 ? 2 : 3;
}

/** Plan de cada escenario: la secuencia de entregas. `fallo` inyecta un error a mitad de ingestión (solo en C). */
const ESCENARIOS: Record<string, { descripcion: string; pasos: () => Paso[]; fallo?: boolean }> = {
  A: {
    descripcion: "en vivo, en orden, una sola vez",
    pasos: () => ENTRADAS.map(vivo),
  },
  B: {
    descripcion: "por historial, en orden, una sola vez, con cierre por lote",
    pasos: () => LOTES.map(historial),
  },
  "C-vivo": {
    descripcion: "en vivo, cada evento 2 o 3 veces, una ingestión falla y se reintenta",
    pasos: () => ENTRADAS.flatMap((e) => Array.from({ length: vecesEntregado(e) }, () => vivo(e))),
    fallo: true,
  },
  "C-historial": {
    descripcion: "historial, cada evento 2 o 3 veces, una ingestión falla y se reintenta",
    pasos: () => LOTES.map((lote) => historial(lote.flatMap((e) => Array.from({ length: vecesEntregado(e) }, () => e)))),
    fallo: true,
  },
  "D-vivo": {
    descripcion: "en vivo: parte del lote, corte y repetición del lote completo",
    pasos: () => [...ENTRADAS.slice(0, 6).map(vivo), ...ENTRADAS.map(vivo)],
  },
  "D-historial": {
    descripcion: "historial: dos lotes, corte y repetición del lote completo",
    pasos: () => [...LOTES.slice(0, 2).map(historial), ...LOTES.map(historial)],
  },
  "E1-vivo-inverso": {
    descripcion: "en vivo, en orden inverso",
    pasos: () => [...ENTRADAS].reverse().map(vivo),
  },
  "E2-historial-inverso": {
    descripcion: "historial, en orden inverso, con cierre por lote",
    pasos: () => troceo([...ENTRADAS].reverse(), 5).map(historial),
  },
  "E3-mezclado": {
    descripcion: "en vivo y por historial a la vez, ambos mezclados (permutaciones distintas)",
    pasos: () => {
      const enVivo = barajar(ENTRADAS, 7);
      const enHistorial = troceo(barajar(ENTRADAS, 11), 4);
      const pasos: Paso[] = [];
      let lote = 0;
      enVivo.forEach((e, i) => {
        pasos.push(vivo(e));
        if (i % 4 === 3 && lote < enHistorial.length) pasos.push(historial(enHistorial[lote++]!));
      });
      return pasos;
    },
  },
};

/* ------------------------------------------------------------------ */
/*  Medición                                                          */
/* ------------------------------------------------------------------ */

interface FilaSnapshot {
  wa: string;
  conversacion: string;
  seq: number;
  sentAt: string;
  tipoMedio: string | null;
}

interface Instantanea {
  mensajes: FilaSnapshot[];
  bandeja: string[];
}

interface Resultado {
  nombre: string;
  instantanea: Instantanea;
  sha: string;
  shaSinMedia: string;
  /** Mensajes en la base del canal y mensajes en conversaciones que no son de la entrada. */
  mensajesBase: number;
  mensajesAjenos: number;
  /** Identificadores de WhatsApp distintos y los repetidos (R1). */
  identificadoresUnicos: number;
  duplicados: string[];
  /** Inversiones de hora dentro de una conversación ordenada por seq (R2). */
  inversiones: string[];
  reintentos: number;
  errores: string[];
}

function canonico(valor: unknown): string {
  return JSON.stringify(ordenarClaves(valor));
}

function ordenarClaves(valor: unknown): unknown {
  if (Array.isArray(valor)) return valor.map(ordenarClaves);
  if (valor && typeof valor === "object") {
    const origen = valor as Record<string, unknown>;
    return Object.fromEntries(Object.keys(origen).sort().map((k) => [k, ordenarClaves(origen[k])]));
  }
  return valor;
}

function sha256(texto: string): string {
  return createHash("sha256").update(texto).digest("hex");
}

function sinMedia(instantanea: Instantanea): unknown {
  return { ...instantanea, mensajes: instantanea.mensajes.map(({ tipoMedio: _omitido, ...resto }) => resto) };
}

function tipoMedioDe(contenido: unknown, contentType: string): string | null {
  const c = contenido as { type?: string };
  return c?.type === "media" ? contentType : null;
}

async function medir(ctx: Contexto, nombre: string): Promise<Resultado> {
  const db = ctx.client.db;
  const conversaciones = await db
    .select({
      id: schema.conversations.id,
      identityId: schema.conversations.identityId,
      lastMessageAt: schema.conversations.lastMessageAt,
      createdAt: schema.conversations.createdAt,
      pinnedAt: schema.conversations.pinnedAt,
      waConversationTimestamp: schema.conversations.waConversationTimestamp,
    })
    .from(schema.conversations)
    .where(eq(schema.conversations.channelId, ctx.channelId));
  const relleno = ctx.fixture.conversationId;
  const filasConv = conversaciones.filter((c) => c.id !== relleno);
  const etiquetaDe = new Map<string, string>();
  for (const c of filasConv) {
    const etiqueta = c.identityId ? ctx.etiquetas.get(c.identityId) : undefined;
    etiquetaDe.set(c.id, etiqueta ?? `ajena:${c.identityId}`);
  }

  const mensajes = await db
    .select({
      wa: schema.messages.providerMessageId,
      conversationId: schema.messages.conversationId,
      seq: schema.messages.seq,
      occurredAt: schema.messages.occurredAt,
      contentType: schema.messages.contentType,
      content: schema.messages.content,
    })
    .from(schema.messages)
    .where(eq(schema.messages.channelId, ctx.channelId));

  const enEntrada = mensajes.filter((m) => etiquetaDe.has(m.conversationId));
  const ajenos = mensajes.length - enEntrada.length;

  const filas: FilaSnapshot[] = enEntrada
    .map((m) => ({
      wa: m.wa ?? "(sin id)",
      conversacion: etiquetaDe.get(m.conversationId)!,
      seq: m.seq,
      sentAt: m.occurredAt ? m.occurredAt.toISOString() : "(sin hora)",
      tipoMedio: tipoMedioDe(m.content, m.contentType),
    }))
    .sort((a, b) => (a.conversacion < b.conversacion ? -1 : a.conversacion > b.conversacion ? 1 : a.seq - b.seq));

  const bandeja = [...filasConv]
    .sort((a, b) => compararBandeja(
      { id: a.id, lastMessageAt: a.lastMessageAt, createdAt: a.createdAt, pinnedAt: a.pinnedAt, waConversationTimestamp: a.waConversationTimestamp },
      { id: b.id, lastMessageAt: b.lastMessageAt, createdAt: b.createdAt, pinnedAt: b.pinnedAt, waConversationTimestamp: b.waConversationTimestamp },
    ))
    .map((c) => etiquetaDe.get(c.id)!);

  const instantanea: Instantanea = { mensajes: filas, bandeja };

  // R1: ningún identificador de WhatsApp dos veces en el canal.
  const cuentaPorId = new Map<string, number>();
  for (const m of mensajes) cuentaPorId.set(m.wa ?? "(sin id)", (cuentaPorId.get(m.wa ?? "(sin id)") ?? 0) + 1);
  const duplicados = [...cuentaPorId].filter(([, n]) => n > 1).map(([id, n]) => `${id} x${n}`);

  // R2: dentro de cada conversación, ordenados por seq, la hora de envío no retrocede.
  const inversiones: string[] = [];
  for (const etiqueta of new Set(filas.map((f) => f.conversacion))) {
    const del = filas.filter((f) => f.conversacion === etiqueta).sort((a, b) => a.seq - b.seq);
    for (let i = 1; i < del.length; i++) {
      if (del[i]!.sentAt < del[i - 1]!.sentAt) {
        inversiones.push(`${etiqueta}: seq ${del[i - 1]!.seq} (${del[i - 1]!.wa} ${del[i - 1]!.sentAt}) > seq ${del[i]!.seq} (${del[i]!.wa} ${del[i]!.sentAt})`);
      }
    }
  }

  return {
    nombre,
    instantanea,
    sha: sha256(canonico(instantanea)),
    shaSinMedia: sha256(canonico(sinMedia(instantanea))),
    mensajesBase: mensajes.length,
    mensajesAjenos: ajenos,
    identificadoresUnicos: cuentaPorId.size,
    duplicados,
    inversiones,
    reintentos: ctx.reintentos.length,
    errores: ctx.errores,
  };
}

/** Referencia calculada directamente de la entrada, sin pasar por la base. */
function referencia(): Instantanea {
  const mensajes: FilaSnapshot[] = [];
  for (const chat of ["C1", "C2", "C3"] as Chat[]) {
    ENTRADAS.filter((e) => e.chat === chat)
      .sort((a, b) => a.minuto - b.minuto)
      .forEach((e, i) =>
        mensajes.push({
          wa: e.wa,
          conversacion: chat,
          seq: i + 1,
          sentAt: iso(e.minuto),
          // El tipo de medio de una imagen es "image" tanto en vivo como por historial (vocabulario único de core).
          tipoMedio: e.tipo === "image" ? "image" : null,
        }),
      );
  }
  mensajes.sort((a, b) => (a.conversacion < b.conversacion ? -1 : a.conversacion > b.conversacion ? 1 : a.seq - b.seq));
  return { mensajes, bandeja: BANDEJA_ESPERADA };
}

const REF = referencia();
const SHA_REF = sha256(canonico(REF));
const SHA_REF_SIN_MEDIA = sha256(canonico(sinMedia(REF)));

/* ------------------------------------------------------------------ */
/*  Ejecución (una vez por escenario) y pruebas                       */
/* ------------------------------------------------------------------ */

const memo = new Map<string, Promise<Resultado>>();

function correr(nombre: string): Promise<Resultado> {
  let promesa = memo.get(nombre);
  if (!promesa) {
    promesa = ejecutar(nombre);
    memo.set(nombre, promesa);
  }
  return promesa;
}

async function ejecutar(nombre: string): Promise<Resultado> {
  const escenario = ESCENARIOS[nombre]!;
  const client = await openMigrated();
  try {
    const fallo: Fallo | null = escenario.fallo ? { wa: "WA-007", hecho: false } : null;
    const ctx = await crearContexto(client, fallo);
    await ejecutarPasos(ctx, escenario.pasos());
    const resultado = await medir(ctx, nombre);
    console.info(
      `SINCRO ${nombre}: mensajes=${resultado.mensajesBase} ajenos=${resultado.mensajesAjenos} ` +
        `bandeja=${resultado.instantanea.bandeja.join(">")} reintentos=${resultado.reintentos} sha256=${resultado.sha}`,
    );
    return resultado;
  } finally {
    await client.close();
  }
}

/** Prueba normal, o un fallo real conocido: en ese caso la prueba pasa solo si la aserción falla (it.fails). */
function prueba(nombre: string, motivo: string | null, fn: () => Promise<void>): void {
  if (motivo) it.fails(`${nombre} [FALLO REAL: ${motivo}]`, fn);
  else it(nombre, fn);
}

const MOTIVO_R2_VIVO =
  "en vivo, seq se asigna por orden de llegada (messaging.ts planIngestInTx, sin colocación); sin cierre de lote la hora retrocede dentro del chat";
const MOTIVO_DUP_VIVO =
  "ingestInbound lanza 23505 messages_channel_provider_message_unique si el mensaje ya llegó por historial (6 eventos): la deduplicación en vivo busca solo por clientRef (EV-...)";
const MOTIVO_MERGE_HIST =
  "ingestHistoryEvent lanza TypeError (reading 'objectKey') si el medio ya se guardó en vivo (3 eventos): history.ts medioSustituible lee stored.media.objectKey sobre el contenido en vivo {type, kind, mediaRef}";

/** Fallos reales por escenario y criterio ("ESCENARIO:CRITERIO"). Sin entrada, la prueba se espera en verde. */
const FALLOS: Record<string, string> = {
  "E1-vivo-inverso:R2": MOTIVO_R2_VIVO,
  "E1-vivo-inverso:SHA": MOTIVO_R2_VIVO,
  "E1-vivo-inverso:SHA_SIN_MEDIA": MOTIVO_R2_VIVO,
  "E3-mezclado:ERRORES": `${MOTIVO_DUP_VIVO}; ${MOTIVO_MERGE_HIST}`,
};

const MOTIVO_EQUIVALENCIA = `${MOTIVO_R2_VIVO} (E1); ${MOTIVO_DUP_VIVO} y ${MOTIVO_MERGE_HIST} (E3)`;

describe("sincronización determinista (C3, R1 a R3, equivalencia)", () => {
  it("la referencia tiene la entrada completa: 16 mensajes, 3 conversaciones y bandeja fija", () => {
    expect(REF.mensajes).toHaveLength(CANTIDAD);
    expect(new Set(ENTRADAS.map((e) => e.wa)).size).toBe(CANTIDAD);
    expect(REF.bandeja).toEqual(["C3", "C1", "C2"]);
  });

  for (const nombre of Object.keys(ESCENARIOS)) {
    const descripcion = ESCENARIOS[nombre]!.descripcion;

    prueba(`${nombre} (${descripcion}): R1 sin duplicados, mensajes = identificadores únicos`, FALLOS[`${nombre}:R1`] ?? null, async () => {
      const r = await correr(nombre);
      expect({ mensajes: r.mensajesBase, unicos: r.identificadoresUnicos, duplicados: r.duplicados, ajenos: r.mensajesAjenos })
        .toEqual({ mensajes: CANTIDAD, unicos: CANTIDAD, duplicados: [], ajenos: 0 });
    });

    prueba(`${nombre}: R2 cronología por conversación (seq y hora de envío)`, FALLOS[`${nombre}:R2`] ?? null, async () => {
      const r = await correr(nombre);
      expect(r.inversiones).toEqual([]);
    });

    prueba(`${nombre}: R3 orden de la bandeja por actividad`, FALLOS[`${nombre}:R3`] ?? null, async () => {
      const r = await correr(nombre);
      expect(r.instantanea.bandeja).toEqual(BANDEJA_ESPERADA);
    });

    prueba(`${nombre}: ninguna entrega falla de forma definitiva`, FALLOS[`${nombre}:ERRORES`] ?? null, async () => {
      const r = await correr(nombre);
      console.info(`SINCRO ${nombre} errores=${r.errores.length} ${JSON.stringify(r.errores)}`);
      expect(r.errores).toEqual([]);
    });

    prueba(`${nombre}: instantánea idéntica a la referencia (sha256)`, FALLOS[`${nombre}:SHA`] ?? null, async () => {
      const r = await correr(nombre);
      expect(r.sha).toBe(SHA_REF);
    });

    prueba(`${nombre}: sin el tipo de medio, la instantánea coincide con la referencia`, FALLOS[`${nombre}:SHA_SIN_MEDIA`] ?? null, async () => {
      const r = await correr(nombre);
      expect(r.shaSinMedia).toBe(SHA_REF_SIN_MEDIA);
    });
  }

  prueba("tipo de medio de la imagen WA-003: en vivo (A) igual que por historial (B)", null, async () => {
    const a = await correr("A");
    const b = await correr("B");
    const enVivo = a.instantanea.mensajes.find((m) => m.wa === "WA-003");
    const porHistorial = b.instantanea.mensajes.find((m) => m.wa === "WA-003");
    console.info(`SINCRO dato WA-003 tipoMedio: vivo=${enVivo?.tipoMedio} historial=${porHistorial?.tipoMedio}`);
    expect(enVivo?.tipoMedio).toBe(porHistorial?.tipoMedio);
  });

  it("C-vivo y C-historial: el fallo inyectado se produjo exactamente una vez y se reintentó", async () => {
    for (const nombre of ["C-vivo", "C-historial"]) {
      const r = await correr(nombre);
      expect(r.reintentos, nombre).toBe(1);
    }
  });

  prueba("todos los escenarios A-E producen el mismo sha256 que la referencia (equivalencia entre formas de entrega)", MOTIVO_EQUIVALENCIA, async () => {
    const shas: Record<string, string> = {};
    for (const nombre of Object.keys(ESCENARIOS)) shas[nombre] = (await correr(nombre)).sha;
    console.info(`SINCRO referencia sha256=${SHA_REF}`);
    const distintos = Object.entries(shas).filter(([, s]) => s !== SHA_REF).map(([n]) => n);
    expect(distintos).toEqual([]);
  });
});
