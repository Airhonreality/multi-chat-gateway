import { beforeEach, afterEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { conversationSortAt, cursorOf } from "../src";
import type {
  ApplicationPorts,
  MessageReceiptRepository,
  AiRun,
  AiDraft,
  CatalogItem,
  Contact,
  Conversation,
  InboundEvent,
  Message,
  OutboxItem,
  PipelineStage,
  Project,
  Secret,
  AuditEntry,
  Note,
  Segment,
} from "../src";

/**
 * Suite de contrato de repositorios (puertos de datos de core/application.ts).
 *
 * Cada implementación (mock en memoria, Drizzle/PGlite, y en el futuro Neon) la ejecuta
 * contra una base limpia. Si una implementación no cumple, se corrige la implementación,
 * salvo que el contrato esté mal especificado (documentarlo en docs/decisions/).
 *
 * Las filas referencian organizaciones y canales por clave foránea en la base real;
 * `prepare` crea esas filas. Los adaptadores en memoria pueden no hacer nada.
 */

export interface ContractWorld {
  orgA: string;
  orgB: string;
  channelA: string;
  channelB: string;
}

export interface RepositoryHarness {
  readonly repos: ApplicationPorts;
  /** Conciliación de recibos (MessageReceiptRepository); en mock y live comparte almacén con messages. */
  readonly receipts: MessageReceiptRepository;
  /** Crea organizaciones y canales referenciados por las pruebas. */
  prepare(world: ContractWorld): Promise<void>;
  /** Carga etapas de pipeline (no forman parte del puerto de lectura). */
  seedStages(stages: PipelineStage[]): Promise<void>;
  close(): Promise<void>;
}

export function newWorld(): ContractWorld {
  return { orgA: randomUUID(), orgB: randomUUID(), channelA: randomUUID(), channelB: randomUUID() };
}

const PAST = () => new Date(Date.now() - 60_000);
const FUTURE = () => new Date(Date.now() + 3_600_000);

function conversation(w: ContractWorld, over: Partial<Conversation> = {}): Conversation {
  const now = new Date();
  return {
    id: randomUUID(),
    organizationId: w.orgA,
    channelId: w.channelA,
    contactId: null,
    identityId: randomUUID(),
    automode: "AI_ON",
    automodeReason: null,
    version: 0,
    lastSeq: 0,
    lastMessageAt: null,
    lastInboundAt: null,
    assigneeMembershipId: null,
    status: "open",
    unreadCount: 0,
    createdAt: now,
    updatedAt: now,
    ...over,
  };
}

function message(conversationId: string, w: ContractWorld, over: Partial<Message> = {}): Message {
  return {
    id: randomUUID(),
    organizationId: w.orgA,
    conversationId,
    seq: 1,
    direction: "outbound",
    authorType: "human",
    authorMembershipId: null,
    aiRunId: null,
    contentType: "text",
    body: "Hola",
    content: { type: "text", text: "Hola" },
    status: "queued",
    providerMessageId: null,
    clientRef: randomUUID(),
    error: null,
    sentAt: null,
    deliveredAt: null,
    readAt: null,
    createdAt: new Date(),
    ...over,
  };
}

function outboxInput(w: ContractWorld, over: Partial<OutboxItem> = {}): Omit<OutboxItem, "id" | "createdAt" | "updatedAt"> {
  return {
    organizationId: w.orgA,
    aggregateType: "message",
    aggregateId: randomUUID(),
    kind: "message.send",
    payload: { ok: true },
    dedupeKey: randomUUID(),
    status: "pending",
    attempts: 0,
    nextAttemptAt: PAST(),
    claimedBy: null,
    claimedUntil: null,
    lastError: null,
    ...over,
  };
}

function inboundInput(w: ContractWorld, over: Partial<InboundEvent> = {}): Omit<InboundEvent, "id" | "receivedAt" | "attempts" | "lastError"> {
  return {
    organizationId: w.orgA,
    channelId: w.channelA,
    providerEventId: `evt-${randomUUID()}`,
    payloadRaw: { raw: true },
    signatureVerified: true,
    processedAt: null,
    ...over,
  };
}

function contact(w: ContractWorld, over: Partial<Contact> = {}): Contact {
  const now = new Date();
  return {
    id: randomUUID(),
    organizationId: w.orgA,
    displayName: "Cliente",
    phoneE164: `+3460${Math.floor(Math.random() * 1e7).toString().padStart(7, "0")}`,
    email: null,
    tags: ["lead"],
    stageId: null,
    projectId: null,
    segment: "lead",
    notesPinned: null,
    createdAt: now,
    updatedAt: now,
    ...over,
  };
}

function catalogItem(w: ContractWorld, over: Partial<CatalogItem> = {}): Omit<CatalogItem, "updatedAt"> {
  return {
    id: randomUUID(),
    organizationId: w.orgA,
    dataSourceId: null,
    externalId: `EXT-${randomUUID()}`,
    sku: `SKU-${randomUUID().slice(0, 8)}`,
    name: "Mueble roble",
    description: null,
    category: "Muebles",
    unit: "pieza",
    priceMinor: 1234n,
    currency: "EUR",
    attributes: {},
    status: "active",
    sourceUpdatedAt: null,
    contentHash: "hash",
    ...over,
  };
}

function project(w: ContractWorld, over: Partial<Project> = {}): Project {
  const now = new Date();
  return {
    id: randomUUID(),
    organizationId: w.orgA,
    name: "Cocina casa Lopez",
    kind: "carpinteria",
    status: "active",
    metadata: {},
    createdAt: now,
    updatedAt: now,
    ...over,
  };
}

function secret(w: ContractWorld, name: string, orgId = w.orgA): Omit<Secret, "id" | "createdAt"> {
  return {
    organizationId: orgId,
    name,
    ciphertext: Buffer.from("cifrado"),
    iv: Buffer.from("iv-iv-iv-iv"),
    authTag: Buffer.from("tag-tag-tag-tag"),
    keyVersion: 1,
    fingerprint: "1234",
  } as Omit<Secret, "id" | "createdAt">;
}

const CRM_MEMBER = randomUUID();

function crmContact(w: ContractWorld, over: Partial<Contact> = {}): Contact {
  return contact(w, { tags: [], segment: "lead", stageId: null, ...over });
}

function auditEntry(w: ContractWorld, entityId: string, over: Partial<AuditEntry> = {}): AuditEntry {
  return {
    id: randomUUID(),
    organizationId: w.orgA,
    actorType: "user",
    actorId: CRM_MEMBER,
    action: "contact.stage.changed",
    entityType: "contact",
    entityId,
    before: { stageId: null },
    after: { stageId: "x" },
    correlationId: null,
    occurredAt: new Date(),
    ...over,
  };
}

function segment(w: ContractWorld, over: Partial<Segment> = {}): Segment {
  const now = new Date();
  return {
    id: randomUUID(),
    organizationId: w.orgA,
    name: `Segmento ${randomUUID().slice(0, 8)}`,
    filter: {},
    memberCount: 0,
    computedAt: null,
    createdAt: now,
    updatedAt: now,
    ...over,
  };
}

function note(w: ContractWorld, contactId: string, body: string, createdAt: Date, over: Partial<Note> = {}): Note {
  return {
    id: randomUUID(),
    organizationId: w.orgA,
    contactId,
    conversationId: null,
    authorMembershipId: CRM_MEMBER,
    body,
    createdAt,
    ...over,
  };
}

export function repositoryContract(
  name: string,
  makeHarness: () => Promise<RepositoryHarness>,
  suite: typeof describe = describe,
): void {
  suite(`contrato de repositorios: ${name}`, () => {
    let h: RepositoryHarness;
    let w: ContractWorld;
    let r: ApplicationPorts;

    beforeEach(async () => {
      h = await makeHarness();
      w = newWorld();
      await h.prepare(w);
      r = h.repos;
    });

    afterEach(async () => {
      await h.close();
    });

    describe("conversaciones", () => {
      it("guarda y recupera una conversación con sus campos de control", async () => {
        const c = conversation(w, { version: 3, lastSeq: 7, automode: "HUMAN", automodeReason: "manual" });
        await r.conversations.save(c);
        const found = await r.conversations.findById(c.id, w.orgA);
        expect(found).not.toBeNull();
        expect(found!.version).toBe(3);
        expect(found!.lastSeq).toBe(7);
        expect(found!.automode).toBe("HUMAN");
        expect(found!.automodeReason).toBe("manual");
      });

      it("no devuelve conversaciones de otra organización", async () => {
        const c = conversation(w);
        await r.conversations.save(c);
        expect(await r.conversations.findById(c.id, w.orgB)).toBeNull();
      });

      it("findByChannelIdentity localiza el hilo por canal e identidad", async () => {
        const c = conversation(w);
        await r.conversations.save(c);
        const found = await r.conversations.findByChannelIdentity(w.channelA, c.identityId!);
        expect(found?.id).toBe(c.id);
        expect(await r.conversations.findByChannelIdentity(w.channelA, randomUUID())).toBeNull();
      });

      it("CAS: avanza version y last_seq solo con la versión esperada", async () => {
        const c = conversation(w, { version: 0, lastSeq: 0, automode: "AI_ON" });
        await r.conversations.save(c);

        const first = await r.conversations.incrementSeqAndVersion(c.id, w.orgA, 0, "AI_ON");
        expect(first).toEqual({ lastSeq: 1, version: 1 });

        const stale = await r.conversations.incrementSeqAndVersion(c.id, w.orgA, 0, "AI_ON");
        expect(stale).toBeNull();

        const after = await r.conversations.findById(c.id, w.orgA);
        expect(after!.version).toBe(1);
        expect(after!.lastSeq).toBe(1);
      });

      it("CAS: con automode distinto de AI_ON no avanza", async () => {
        const c = conversation(w, { automode: "HUMAN" });
        await r.conversations.save(c);
        expect(await r.conversations.incrementSeqAndVersion(c.id, w.orgA, 0, "AI_ON")).toBeNull();
        expect((await r.conversations.findById(c.id, w.orgA))!.version).toBe(0);
      });

      it("sin versión esperada (humano) siempre avanza", async () => {
        const c = conversation(w, { version: 5, lastSeq: 2 });
        await r.conversations.save(c);
        expect(await r.conversations.incrementSeqAndVersion(c.id, w.orgA, null)).toEqual({ lastSeq: 3, version: 6 });
      });

      it("CAS: otra organización no puede avanzar la conversación", async () => {
        const c = conversation(w);
        await r.conversations.save(c);
        expect(await r.conversations.incrementSeqAndVersion(c.id, w.orgB, null)).toBeNull();
        expect((await r.conversations.findById(c.id, w.orgA))!.version).toBe(0);
      });

      it("setAutomodeIfVersion: con la versión esperada cambia modo, motivo y avanza versión", async () => {
        const c = conversation(w, { version: 2, automode: "AI_ON", automodeReason: null });
        await r.conversations.save(c);
        expect(await r.conversations.setAutomodeIfVersion(c.id, w.orgA, 2, "HUMAN", "Cliente pide humano")).toEqual({ version: 3 });
        expect(await r.conversations.findById(c.id, w.orgA)).toMatchObject({
          automode: "HUMAN",
          automodeReason: "Cliente pide humano",
          version: 3,
        });
      });

      it("setAutomodeIfVersion: con versión obsoleta devuelve conflicto y no modifica la fila", async () => {
        const c = conversation(w, { version: 2, automode: "AI_ON" });
        await r.conversations.save(c);
        expect(await r.conversations.setAutomodeIfVersion(c.id, w.orgA, 1, "HUMAN", null)).toBeNull();
        expect(await r.conversations.findById(c.id, w.orgA)).toMatchObject({ automode: "AI_ON", version: 2 });
      });

      it("setAutomodeIfVersion: otra organización no puede cambiar el modo", async () => {
        const c = conversation(w, { version: 0, automode: "AI_ON" });
        await r.conversations.save(c);
        expect(await r.conversations.setAutomodeIfVersion(c.id, w.orgB, 0, "HUMAN", null)).toBeNull();
        expect(await r.conversations.findById(c.id, w.orgA)).toMatchObject({ automode: "AI_ON", version: 0 });
      });

      it("setAutomodeIfVersion: dos cambios simultáneos con la misma versión, exactamente uno gana", async () => {
        const c = conversation(w, { version: 4, automode: "AI_ON" });
        await r.conversations.save(c);
        const [a, b] = await Promise.all([
          r.conversations.setAutomodeIfVersion(c.id, w.orgA, 4, "HUMAN", "operador A"),
          r.conversations.setAutomodeIfVersion(c.id, w.orgA, 4, "HUMAN", "operador B"),
        ]);
        const winners = [a, b].filter((x) => x !== null);
        expect(winners).toEqual([{ version: 5 }]);
        const after = await r.conversations.findById(c.id, w.orgA);
        expect(after).toMatchObject({ automode: "HUMAN", version: 5 });
        expect(["operador A", "operador B"]).toContain(after!.automodeReason);
      });
    });

    describe("escrituras concurrentes de la conversación (D97)", () => {
      it("un objeto leído antes de un avance no baja version ni lastSeq al guardarse", async () => {
        const c = conversation(w, { version: 2, lastSeq: 2 });
        await r.conversations.save(c);
        const leido = (await r.conversations.findById(c.id, w.orgA))!;
        expect(await r.conversations.incrementSeqAndVersion(c.id, w.orgA, 2, null)).toEqual({ lastSeq: 3, version: 3 });
        await r.conversations.save({ ...leido, lastSeq: 2, version: 2, unreadCount: 9 });
        expect(await r.conversations.findById(c.id, w.orgA)).toMatchObject({ version: 3, lastSeq: 3, unreadCount: 0 });
      });

      it("guardar un objeto leído antes no revierte el modo de IA ni el motivo cambiados después", async () => {
        const c = conversation(w, { version: 1, automode: "AI_ON", automodeReason: null });
        await r.conversations.save(c);
        const leido = (await r.conversations.findById(c.id, w.orgA))!;
        expect(await r.conversations.setAutomodeIfVersion(c.id, w.orgA, 1, "HUMAN", "operador")).toEqual({ version: 2 });
        await r.conversations.save({ ...leido, automode: "AI_ON", automodeReason: null });
        expect(await r.conversations.findById(c.id, w.orgA)).toMatchObject({ automode: "HUMAN", automodeReason: "operador", version: 2 });
      });

      it("guardar un objeto leído antes no borra la asignación ni la deja en la versión anterior", async () => {
        const c = conversation(w, { version: 1 });
        await r.conversations.save(c);
        const leido = (await r.conversations.findById(c.id, w.orgA))!;
        const operador = randomUUID();
        await r.conversations.setAssignee(c.id, w.orgA, operador);
        await r.conversations.save({ ...leido, assigneeMembershipId: null });
        expect((await r.conversations.findById(c.id, w.orgA))?.assigneeMembershipId).toBe(operador);
      });

      it("registrarEntrante suma una no leída, fija la hora de entrada y no toca version ni lastSeq", async () => {
        const c = conversation(w, { version: 4, lastSeq: 4, unreadCount: 1 });
        await r.conversations.save(c);
        const primera = new Date(Date.now() - 120_000);
        const segunda = new Date(primera.getTime() + 60_000);
        await r.conversations.registrarEntrante(c.id, w.orgA, { occurredAt: primera, now: new Date() });
        await r.conversations.registrarEntrante(c.id, w.orgA, { occurredAt: segunda, now: new Date() });
        const found = await r.conversations.findById(c.id, w.orgA);
        expect(found).toMatchObject({ unreadCount: 3, version: 4, lastSeq: 4, status: "open" });
        expect(found?.lastInboundAt?.getTime()).toBe(segunda.getTime());
        expect(found?.lastMessageAt?.getTime()).toBe(segunda.getTime());
      });

      it("registrarEntrante con una hora fuera de rango cuenta la no leída y no cambia la hora del último mensaje", async () => {
        const c = conversation(w, { lastMessageAt: new Date("2026-12-10T10:00:00Z") });
        await r.conversations.save(c);
        await r.conversations.registrarEntrante(c.id, w.orgA, { occurredAt: new Date(0), now: new Date() });
        const found = await r.conversations.findById(c.id, w.orgA);
        expect(found?.unreadCount).toBe(1);
        expect(found?.lastMessageAt?.toISOString()).toBe("2026-12-10T10:00:00.000Z");
      });

      it("setLastSeqIfVersion fija lastSeq solo con la versión leída; con versión obsoleta no escribe", async () => {
        const c = conversation(w, { version: 2, lastSeq: 2 });
        await r.conversations.save(c);
        expect(await r.conversations.setLastSeqIfVersion(c.id, w.orgA, 1, 9)).toBe(false);
        expect(await r.conversations.setLastSeqIfVersion(c.id, w.orgB, 2, 9)).toBe(false);
        expect(await r.conversations.findById(c.id, w.orgA)).toMatchObject({ lastSeq: 2, version: 2 });
        expect(await r.conversations.setLastSeqIfVersion(c.id, w.orgA, 2, 5)).toBe(true);
        expect(await r.conversations.findById(c.id, w.orgA)).toMatchObject({ lastSeq: 5, version: 2 });
      });

      it("setAssignee fija el operador sin tocar version, lastSeq, no leídas ni modo", async () => {
        const c = conversation(w, { version: 2, lastSeq: 2, unreadCount: 4, automode: "HUMAN" });
        await r.conversations.save(c);
        const operador = randomUUID();
        await r.conversations.setAssignee(c.id, w.orgA, operador);
        expect(await r.conversations.findById(c.id, w.orgA)).toMatchObject({
          assigneeMembershipId: operador,
          version: 2,
          lastSeq: 2,
          unreadCount: 4,
          automode: "HUMAN",
        });
        await r.conversations.setAssignee(c.id, w.orgA, null);
        expect((await r.conversations.findById(c.id, w.orgA))?.assigneeMembershipId).toBeNull();
      });

      it("avanzarUltimoMensaje sube la hora, nunca la baja, y fuera de rango o de otra organización no cambia nada", async () => {
        const c = conversation(w, { version: 1, lastSeq: 1, unreadCount: 2, lastMessageAt: new Date("2026-12-10T10:00:00Z") });
        await r.conversations.save(c);
        await r.conversations.avanzarUltimoMensaje(c.id, w.orgA, new Date("2026-12-12T10:00:00Z"));
        await r.conversations.avanzarUltimoMensaje(c.id, w.orgA, new Date("2026-12-11T10:00:00Z"));
        await r.conversations.avanzarUltimoMensaje(c.id, w.orgA, new Date(0));
        await r.conversations.avanzarUltimoMensaje(c.id, w.orgB, new Date("2026-12-13T10:00:00Z"));
        expect(await r.conversations.findById(c.id, w.orgA)).toMatchObject({ version: 1, lastSeq: 1, unreadCount: 2 });
        expect((await r.conversations.findById(c.id, w.orgA))?.lastMessageAt?.toISOString()).toBe("2026-12-12T10:00:00.000Z");
      });
    });

    describe("listados paginados (bandeja)", () => {
      /** Cinco conversaciones de la organización A con claves de orden mezcladas, y una de B. */
      async function seedBoard() {
        const base = Date.now() - 600_000;
        const list: Conversation[] = [];
        for (let i = 0; i < 5; i++) {
          const c = conversation(w, {
            createdAt: new Date(base + i * 1000),
            lastMessageAt: i % 2 === 0 ? new Date(base + 100_000 + i) : null,
          });
          await r.conversations.save(c);
          list.push(c);
        }
        await r.conversations.save(conversation(w, { organizationId: w.orgB, channelId: w.channelB }));
        return list;
      }

      it("conversations.listByOrganization sin página devuelve las de la organización, por fecha de actividad desc", async () => {
        const seeded = await seedBoard();
        const list = await r.conversations.listByOrganization(w.orgA);
        expect(list.map((c) => c.id)).toEqual(
          [...seeded]
            .sort((a, b) => conversationSortAt(b).getTime() - conversationSortAt(a).getTime())
            .map((c) => c.id),
        );
        expect(list.every((c) => c.organizationId === w.orgA)).toBe(true);
      });

      it("conversations.listBandeja sin avisos que ocultar devuelve lo mismo que listByOrganization, en el mismo orden", async () => {
        await seedBoard();
        const todas = (await r.conversations.listByOrganization(w.orgA)).map((c) => c.id);
        const bandeja = (await r.conversations.listBandeja(w.orgA)).map((c) => c.id);
        expect(bandeja).toEqual(todas);
      });

      it("conversations.listBandeja pone los fijados primero (hora de fijado desc) y oculta los archivados sin borrarlos", async () => {
        const seeded = await seedBoard();
        const porActividad = [...seeded].sort((a, b) => conversationSortAt(b).getTime() - conversationSortAt(a).getTime());
        const masReciente = porActividad[0]!;
        const menosReciente = porActividad[porActividad.length - 1]!;
        const otroFijado = porActividad[1]!;
        // Dos fijados: el de fijado más reciente va antes que el más antiguo, aunque ambos sean menos activos que el resto.
        await r.conversations.registrarEstadoChat(menosReciente.id, w.orgA, { pinnedAt: new Date(1_900_000_000_000) });
        await r.conversations.registrarEstadoChat(otroFijado.id, w.orgA, { pinnedAt: new Date(1_900_000_100_000) });
        // Archivado: sale de la bandeja, pero sigue en el listado completo.
        await r.conversations.registrarEstadoChat(masReciente.id, w.orgA, { archived: true });

        const bandeja = (await r.conversations.listBandeja(w.orgA)).map((c) => c.id);
        expect(bandeja.slice(0, 2)).toEqual([otroFijado.id, menosReciente.id]);
        expect(bandeja).not.toContain(masReciente.id);
        expect(bandeja).toHaveLength(porActividad.length - 1);
        const completo = (await r.conversations.listByOrganization(w.orgA)).map((c) => c.id);
        expect(completo).toContain(masReciente.id);
        // Desfijar: vuelve al orden por actividad.
        await r.conversations.registrarEstadoChat(menosReciente.id, w.orgA, { pinnedAt: null });
        await r.conversations.registrarEstadoChat(otroFijado.id, w.orgA, { pinnedAt: null });
        const trasDesfijar = (await r.conversations.listBandeja(w.orgA)).map((c) => c.id);
        expect(trasDesfijar).toEqual(porActividad.filter((c) => c.id !== masReciente.id).map((c) => c.id));
      });

      it("conversations.listPinnedByChannel devuelve solo las fijadas del canal y de la organización, archivadas o no", async () => {
        // El fijado se escribe como en el resto del estado de chat (registrarEstadoChat), no con save.
        const fijadaActiva = conversation(w);
        const fijadaArchivada = conversation(w);
        const sinFijar = conversation(w);
        const otroCanal = conversation(w, { channelId: w.channelB });
        const otraOrg = conversation(w, { organizationId: w.orgB, channelId: w.channelA });
        for (const c of [fijadaActiva, fijadaArchivada, sinFijar, otroCanal, otraOrg]) await r.conversations.save(c);
        await r.conversations.registrarEstadoChat(fijadaActiva.id, w.orgA, { pinnedAt: new Date(1_900_000_000_000) });
        await r.conversations.registrarEstadoChat(fijadaArchivada.id, w.orgA, { pinnedAt: new Date(1_900_000_100_000), archived: true });
        await r.conversations.registrarEstadoChat(otroCanal.id, w.orgA, { pinnedAt: new Date(1_900_000_000_000) });
        await r.conversations.registrarEstadoChat(otraOrg.id, w.orgB, { pinnedAt: new Date(1_900_000_000_000) });

        const fijadas = (await r.conversations.listPinnedByChannel(w.orgA, w.channelA)).map((c) => c.id).sort();
        expect(fijadas).toEqual([fijadaActiva.id, fijadaArchivada.id].sort());
      });

      it("conversations.listByOrganization con cursor recorre todo sin repetir ni saltar elementos", async () => {
        const seeded = await seedBoard();
        const all = (await r.conversations.listByOrganization(w.orgA)).map((c) => c.id);
        const seen: string[] = [];
        let after: ReturnType<typeof cursorOf> | null = null;
        for (let guard = 0; guard < 10; guard++) {
          const page: Conversation[] = await r.conversations.listByOrganization(w.orgA, { limit: 2, after });
          seen.push(...page.map((c) => c.id));
          if (page.length < 2) break;
          const last: Conversation = page[page.length - 1]!;
          after = cursorOf(last, conversationSortAt(last));
        }
        expect(seen).toEqual(all);
        expect(seen).toHaveLength(seeded.length);
      });

      it("conversations.listByOrganization rechaza un límite de página fuera de rango", async () => {
        await seedBoard();
        await expect(r.conversations.listByOrganization(w.orgA, { limit: 0 })).rejects.toThrow();
        await expect(r.conversations.listByOrganization(w.orgA, { limit: 1.5 })).rejects.toThrow();
      });

      it("aiDrafts.listByConversation: del más reciente al más antiguo, paginado y sin cruzar conversaciones", async () => {
        const c = conversation(w);
        const other = conversation(w);
        await r.conversations.save(c);
        await r.conversations.save(other);
        const draft = (conversationId: string, organizationId = w.orgA): Omit<AiDraft, "id" | "createdAt"> => ({
          organizationId,
          conversationId,
          messageId: null,
          aiRunId: null,
          reason: "approval_required",
          body: "Borrador",
          actions: [],
          status: "pending",
          decidedByMembershipId: null,
          decidedAt: null,
        });
        for (let i = 0; i < 4; i++) await r.aiDrafts.create(draft(c.id));
        await r.aiDrafts.create(draft(other.id));
        const convB = conversation(w, { organizationId: w.orgB, channelId: w.channelB });
        await r.conversations.save(convB);
        await r.aiDrafts.create(draft(convB.id, w.orgB));

        const all = await r.aiDrafts.listByConversation(c.id, w.orgA);
        expect(all).toHaveLength(4);
        expect(all.every((d) => d.conversationId === c.id && d.organizationId === w.orgA)).toBe(true);
        const times = all.map((d) => d.createdAt.getTime());
        expect([...times].sort((a, b) => b - a)).toEqual(times);

        const seen: string[] = [];
        let after: ReturnType<typeof cursorOf> | null = null;
        for (let guard = 0; guard < 10; guard++) {
          const page: AiDraft[] = await r.aiDrafts.listByConversation(c.id, w.orgA, { limit: 3, after });
          seen.push(...page.map((d) => d.id));
          if (page.length < 3) break;
          const last: AiDraft = page[page.length - 1]!;
          after = cursorOf(last, last.createdAt);
        }
        expect(seen).toEqual(all.map((d) => d.id));
        expect(await r.aiDrafts.listByConversation(c.id, w.orgB)).toEqual([]);
        expect(await r.aiDrafts.listByConversation(convB.id, w.orgB)).toHaveLength(1);
        expect(await r.aiDrafts.listByConversation(convB.id, w.orgA)).toEqual([]);
      });
    });

    describe("mensajes", () => {
      it("guarda y recupera un mensaje", async () => {
        const c = conversation(w);
        await r.conversations.save(c);
        const m = message(c.id, w, { seq: 1, body: "Precio?" });
        await r.messages.save(m);
        const found = await r.messages.findById(m.id, w.orgA);
        expect(found?.body).toBe("Precio?");
        expect(found?.seq).toBe(1);
        expect(found?.status).toBe("queued");
      });

      it("findByConversation devuelve los mensajes ordenados por seq", async () => {
        const c = conversation(w);
        await r.conversations.save(c);
        await r.messages.save(message(c.id, w, { seq: 2, body: "segundo" }));
        await r.messages.save(message(c.id, w, { seq: 1, body: "primero" }));
        const list = await r.messages.findByConversation(c.id, w.orgA);
        expect(list.map((m) => m.body)).toEqual(["primero", "segundo"]);
      });

      it("una segunda inserción con el mismo clientRef en la conversación no duplica el mensaje", async () => {
        const c = conversation(w);
        await r.conversations.save(c);
        const clientRef = randomUUID();
        const first = message(c.id, w, { seq: 1, clientRef, body: "original" });
        await r.messages.save(first);
        await r.messages.save(message(c.id, w, { seq: 2, clientRef, body: "reintento" }));
        const list = await r.messages.findByConversation(c.id, w.orgA);
        expect(list).toHaveLength(1);
        expect(list[0]!.id).toBe(first.id);
        expect(list[0]!.body).toBe("original");
      });

      it("updateStatus actualiza estado y referencia del proveedor", async () => {
        const c = conversation(w);
        await r.conversations.save(c);
        const m = message(c.id, w, { seq: 1 });
        await r.messages.save(m);
        await r.messages.updateStatus(m.id, w.orgA, "sent", "wamid-1");
        const found = await r.messages.findById(m.id, w.orgA);
        expect(found?.status).toBe("sent");
        expect(found?.providerMessageId).toBe("wamid-1");
      });

      it("updateStatus no altera mensajes de otra organización", async () => {
        const c = conversation(w);
        await r.conversations.save(c);
        const m = message(c.id, w, { seq: 1 });
        await r.messages.save(m);
        await r.messages.updateStatus(m.id, w.orgB, "failed");
        expect((await r.messages.findById(m.id, w.orgA))?.status).toBe("queued");
        expect(await r.messages.findById(m.id, w.orgB)).toBeNull();
      });
    });

    describe("recibos de entrega (MessageReceiptRepository)", () => {
      it("findByProviderMessageId localiza el mensaje por id de proveedor dentro de la organización", async () => {
        const c = conversation(w);
        await r.conversations.save(c);
        const m = message(c.id, w, { seq: 1, status: "sent", providerMessageId: "wamid-r1" });
        await r.messages.save(m);
        expect((await h.receipts.findByProviderMessageId("wamid-r1", w.orgA))?.id).toBe(m.id);
        expect(await h.receipts.findByProviderMessageId("wamid-r1", w.orgB)).toBeNull();
        expect(await h.receipts.findByProviderMessageId("wamid-no-existe", w.orgA)).toBeNull();
      });

      it("applyReceipt escribe estado y marcas de tiempo; la lectura posterior lo refleja", async () => {
        const c = conversation(w);
        await r.conversations.save(c);
        const m = message(c.id, w, { seq: 1, status: "sent", providerMessageId: "wamid-r2" });
        await r.messages.save(m);
        const at = new Date("2030-01-01T10:00:00Z");
        await h.receipts.applyReceipt(m.id, w.orgA, { status: "read", deliveredAt: at, readAt: at, error: null });
        const found = await r.messages.findById(m.id, w.orgA);
        expect(found?.status).toBe("read");
        expect(found?.deliveredAt?.getTime()).toBe(at.getTime());
        expect(found?.readAt?.getTime()).toBe(at.getTime());
      });

      it("applyReceipt con otra organización no modifica el mensaje ni lanza", async () => {
        const c = conversation(w);
        await r.conversations.save(c);
        const m = message(c.id, w, { seq: 1, status: "sent", providerMessageId: "wamid-r3" });
        await r.messages.save(m);
        await expect(
          h.receipts.applyReceipt(m.id, w.orgB, { status: "failed", deliveredAt: null, readAt: null, error: null }),
        ).resolves.toBeUndefined();
        expect((await r.messages.findById(m.id, w.orgA))?.status).toBe("sent");
      });
    });

    describe("recibos pendientes (llegan antes que el wamid)", () => {
      const at = (minutes: number) => new Date(Date.UTC(2030, 0, 1, 10, minutes));

      it("recordPending y takePending: devuelven los recibos del wamid por occurredAt y los quitan", async () => {
        await h.receipts.recordPending(w.orgA, "wamid-pend-1", { status: "read", occurredAt: at(2), errorCode: null });
        await h.receipts.recordPending(w.orgA, "wamid-pend-1", { status: "delivered", occurredAt: at(1), errorCode: null });
        const taken = await h.receipts.takePending(w.orgA, "wamid-pend-1");
        expect(taken.map((t) => t.status)).toEqual(["delivered", "read"]);
        expect(taken[0]!.occurredAt.getTime()).toBe(at(1).getTime());
        expect(await h.receipts.takePending(w.orgA, "wamid-pend-1")).toEqual([]);
      });

      it("recordPending es idempotente por estado: un reenvío del mismo recibo no duplica", async () => {
        await h.receipts.recordPending(w.orgA, "wamid-pend-2", { status: "delivered", occurredAt: at(1), errorCode: null });
        await h.receipts.recordPending(w.orgA, "wamid-pend-2", { status: "delivered", occurredAt: at(1), errorCode: null });
        expect(await h.receipts.takePending(w.orgA, "wamid-pend-2")).toHaveLength(1);
      });

      it("los pendientes no cruzan organizaciones ni id de proveedor", async () => {
        await h.receipts.recordPending(w.orgB, "wamid-pend-3", { status: "read", occurredAt: at(1), errorCode: null });
        expect(await h.receipts.takePending(w.orgA, "wamid-pend-3")).toEqual([]);
        expect(await h.receipts.takePending(w.orgA, "wamid-pend-otro")).toEqual([]);
        expect(await h.receipts.takePending(w.orgB, "wamid-pend-3")).toHaveLength(1);
      });

      it("guarda el código de error del recibo fallido", async () => {
        await h.receipts.recordPending(w.orgA, "wamid-pend-4", { status: "failed", occurredAt: at(1), errorCode: "131026" });
        const [taken] = await h.receipts.takePending(w.orgA, "wamid-pend-4");
        expect(taken).toMatchObject({ status: "failed", errorCode: "131026" });
      });

      it("lockProviderMessageId se puede tomar y liberar sin error", async () => {
        await expect(h.receipts.lockProviderMessageId(w.orgA, "wamid-lock")).resolves.toBeUndefined();
      });
    });

    describe("outbox", () => {
      it("un item se reclama una sola vez", async () => {
        const item = await r.outbox.insert(outboxInput(w));
        const first = await r.outbox.claimPending(50, "worker-1", 60);
        expect(first.map((i) => i.id)).toContain(item);
        expect(first.find((i) => i.id === item)?.status).toBe("claimed");
        const second = await r.outbox.claimPending(50, "worker-2", 60);
        expect(second.map((i) => i.id)).not.toContain(item);
      });

      // Proceso caído: el worker reclama con un lease que ya venció y nunca libera el item.
      it("un lease vencido (proceso caído) vuelve a ser reclamable y se marca como recuperado", async () => {
        const item = await r.outbox.insert(outboxInput(w));
        const primero = await r.outbox.claimPending(50, "worker-caido", 0);
        expect(primero.find((i) => i.id === item)?.leaseRecovered).toBe(false);
        const segundo = await r.outbox.claimPending(50, "worker-2", 60);
        const recuperado = segundo.find((i) => i.id === item);
        expect(recuperado).toBeDefined();
        expect(recuperado?.leaseRecovered).toBe(true);
        expect(recuperado?.claimedBy).toBe("worker-2");
      });

      it("un lease vigente no se reclama aunque el item siga en estado claimed", async () => {
        const item = await r.outbox.insert(outboxInput(w));
        await r.outbox.claimPending(50, "worker-1", 60);
        const otro = await r.outbox.claimPending(50, "worker-2", 60);
        expect(otro.map((i) => i.id)).not.toContain(item);
      });

      it("claimPending respeta el límite del lote", async () => {
        const ids = [
          await r.outbox.insert(outboxInput(w)),
          await r.outbox.insert(outboxInput(w)),
          await r.outbox.insert(outboxInput(w)),
        ];
        const lote1 = await r.outbox.claimPending(2, "worker-1", 60);
        expect(lote1).toHaveLength(2);
        const lote2 = await r.outbox.claimPending(10, "worker-1", 60);
        const claimed = [...lote1, ...lote2].map((i) => i.id);
        expect(new Set(claimed)).toEqual(new Set(ids));
      });

      it("insert con la misma clave de deduplicación devuelve el mismo id y no crea otro item", async () => {
        const dedupeKey = randomUUID();
        const a = await r.outbox.insert(outboxInput(w, { dedupeKey }));
        const b = await r.outbox.insert(outboxInput(w, { dedupeKey }));
        expect(b).toBe(a);
        const claimed = await r.outbox.claimPending(50, "worker-1", 60);
        expect(claimed.filter((i) => i.dedupeKey === dedupeKey)).toHaveLength(1);
      });

      it("markRetry aplaza el item; cuando su hora llega vuelve a ser reclamable", async () => {
        const item = await r.outbox.insert(outboxInput(w));
        await r.outbox.claimPending(50, "worker-1", 60);
        await r.outbox.markRetry(item, FUTURE(), { code: "timeout" });
        expect((await r.outbox.claimPending(50, "worker-1", 60)).map((i) => i.id)).not.toContain(item);
        await r.outbox.markRetry(item, PAST(), { code: "timeout" });
        expect((await r.outbox.claimPending(50, "worker-1", 60)).map((i) => i.id)).toContain(item);
      });

      it("markDone y markDead sacan el item de la cola de reclamo", async () => {
        const done = await r.outbox.insert(outboxInput(w));
        const dead = await r.outbox.insert(outboxInput(w));
        await r.outbox.claimPending(50, "worker-1", 60);
        await r.outbox.markDone(done);
        await r.outbox.markDead(dead, { code: "permanent" });
        const claimed = (await r.outbox.claimPending(50, "worker-1", 60)).map((i) => i.id);
        expect(claimed).not.toContain(done);
        expect(claimed).not.toContain(dead);
      });
    });

    describe("eventos de entrada (idempotencia)", () => {
      it("insertIdempotent: la segunda llamada con el mismo providerEventId no inserta", async () => {
        const input = inboundInput(w, { providerEventId: "evt-same" });
        const first = await r.inboundEvents.insertIdempotent(input);
        const second = await r.inboundEvents.insertIdempotent(input);
        expect(first.inserted).toBe(true);
        expect(second.inserted).toBe(false);
        expect(second.id).toBe(first.id);
      });

      it("el mismo providerEventId en otro canal es un evento distinto", async () => {
        const a = await r.inboundEvents.insertIdempotent(inboundInput(w, { providerEventId: "evt-x", channelId: w.channelA }));
        const b = await r.inboundEvents.insertIdempotent(inboundInput(w, { providerEventId: "evt-x", channelId: w.channelB, organizationId: w.orgB }));
        expect(b.inserted).toBe(true);
        expect(b.id).not.toBe(a.id);
      });

      it("findUnprocessed excluye los eventos ya marcados como procesados", async () => {
        const { id } = await r.inboundEvents.insertIdempotent(inboundInput(w));
        // Un minuto negativo incluye todo lo recibido hasta ahora.
        expect((await r.inboundEvents.findUnprocessed(-1)).map((e) => e.id)).toContain(id);
        await r.inboundEvents.markProcessed(id);
        expect((await r.inboundEvents.findUnprocessed(-1)).map((e) => e.id)).not.toContain(id);
      });
    });

    describe("contactos", () => {
      it("upsert crea y después actualiza el mismo contacto", async () => {
        const c = contact(w, { displayName: "Ana" });
        await r.contacts.upsert(c);
        await r.contacts.upsert({ ...c, displayName: "Ana Ruiz" });
        const found = await r.contacts.findById(c.id, w.orgA);
        expect(found?.displayName).toBe("Ana Ruiz");
      });

      it("no devuelve contactos de otra organización", async () => {
        const c = contact(w);
        await r.contacts.upsert(c);
        expect(await r.contacts.findById(c.id, w.orgB)).toBeNull();
      });
    });

    describe("IA: ejecuciones y borradores", () => {
      it("crea una ejecución y la cierra sin error", async () => {
        const c = conversation(w);
        await r.conversations.save(c);
        const run: Omit<AiRun, "id" | "createdAt"> = {
          organizationId: w.orgA,
          conversationId: c.id,
          triggeringMessageId: null,
          stage: "generator",
          promptVersionId: null,
          modelProfileId: null,
          inputHash: null,
          input: { q: 1 },
          output: null,
          status: "running",
          inputTokens: null,
          outputTokens: null,
          costMicroUsd: null,
          latencyMs: null,
          error: null,
          finishedAt: null,
        };
        const id = await r.aiRuns.create(run);
        expect(typeof id).toBe("string");
        await expect(r.aiRuns.finish(id, { status: "ok", output: { ok: true }, latencyMs: 12 })).resolves.toBeUndefined();
      });

      it("crea un borrador pendiente y cambia su estado", async () => {
        const c = conversation(w);
        await r.conversations.save(c);
        const draft: Omit<AiDraft, "id" | "createdAt"> = {
          organizationId: w.orgA,
          conversationId: c.id,
          messageId: null,
          aiRunId: null,
          reason: "approval_required",
          body: "Borrador",
          actions: [],
          status: "pending",
          decidedByMembershipId: null,
          decidedAt: null,
        };
        const id = await r.aiDrafts.create(draft);
        expect(typeof id).toBe("string");
        await expect(r.aiDrafts.updateStatus(id, "approved", null)).resolves.toBeUndefined();
      });
    });

    describe("catálogo", () => {
      it("guarda, recupera y conserva el precio en unidades menores", async () => {
        const item = catalogItem(w, { priceMinor: 1234n });
        await r.catalog.upsert(item);
        const found = await r.catalog.getById(item.id, w.orgA);
        expect(found?.priceMinor).toBe(1234n);
        expect(found?.name).toBe("Mueble roble");
      });

      it("upsert con el mismo id actualiza el registro", async () => {
        const item = catalogItem(w);
        await r.catalog.upsert(item);
        await r.catalog.upsert({ ...item, name: "Mueble nogal", priceMinor: 9900n });
        const found = await r.catalog.getById(item.id, w.orgA);
        expect(found?.name).toBe("Mueble nogal");
        expect(found?.priceMinor).toBe(9900n);
      });

      it("search filtra por organización y por texto, con límite", async () => {
        await r.catalog.upsert(catalogItem(w, { name: "Mesa roble" }));
        await r.catalog.upsert(catalogItem(w, { name: "Mesa nogal" }));
        await r.catalog.upsert(catalogItem(w, { name: "Silla pino" }));
        await r.catalog.upsert(catalogItem(w, { organizationId: w.orgB, name: "Mesa ajena" }));

        const mesas = await r.catalog.search(w.orgA, "mesa");
        expect(mesas.map((i) => i.name).sort()).toEqual(["Mesa nogal", "Mesa roble"]);
        expect(await r.catalog.search(w.orgA, "mesa", 1)).toHaveLength(1);
        expect(await r.catalog.search(w.orgB, "mesa")).toHaveLength(1);
      });

      it("search trata % y _ como texto literal", async () => {
        await r.catalog.upsert(catalogItem(w, { name: "Mesa roble" }));
        expect(await r.catalog.search(w.orgA, "%")).toHaveLength(0);
        expect(await r.catalog.search(w.orgA, "_")).toHaveLength(0);
      });

      it("getById no devuelve ítems de otra organización", async () => {
        const item = catalogItem(w);
        await r.catalog.upsert(item);
        expect(await r.catalog.getById(item.id, w.orgB)).toBeNull();
      });
    });

    describe("proyectos, etapas y secretos", () => {
      it("proyectos: guarda, actualiza y lista solo los de la organización", async () => {
        const p = project(w, { name: "Cocina" });
        await r.projects.save(p);
        await r.projects.save({ ...p, name: "Cocina reformada" });
        await r.projects.save(project(w, { organizationId: w.orgB, name: "Ajeno" }));
        const list = await r.projects.listByOrganization(w.orgA);
        expect(list.map((x) => x.name)).toEqual(["Cocina reformada"]);
      });

      it("etapas: se listan ordenadas por posición y por organización", async () => {
        await h.seedStages([
          { id: randomUUID(), organizationId: w.orgA, name: "Presupuesto", position: 2, kind: "quote" },
          { id: randomUUID(), organizationId: w.orgA, name: "Lead", position: 1, kind: "lead" },
          { id: randomUUID(), organizationId: w.orgB, name: "Otra", position: 1, kind: "lead" },
        ]);
        const list = await r.pipelineStages.listByOrganization(w.orgA);
        expect(list.map((s) => s.name)).toEqual(["Lead", "Presupuesto"]);
        expect(await r.pipelineStages.listByOrganization(randomUUID())).toEqual([]);
      });

      it("secretos: guarda y recupera el cifrado por nombre y organización", async () => {
        const name = `channel.token.${randomUUID()}`;
        const id = await r.secrets.save(secret(w, name));
        expect(typeof id).toBe("string");
        const found = await r.secrets.getByName(w.orgA, name);
        expect(found).not.toBeNull();
        expect(Buffer.compare(found!.ciphertext, Buffer.from("cifrado"))).toBe(0);
        expect(found!.keyVersion).toBe(1);
      });

      it("secretos: otra organización no ve el secreto", async () => {
        const name = `source.key.${randomUUID()}`;
        await r.secrets.save(secret(w, name));
        expect(await r.secrets.getByName(w.orgB, name)).toBeNull();
      });
    });
    describe("CRM: etapas y auditoría", () => {
      let lead: PipelineStage;
      let quote: PipelineStage;
      let otherOrgStage: PipelineStage;

      beforeEach(async () => {
        lead = { id: randomUUID(), organizationId: w.orgA, name: "Lead", position: 1, kind: "lead" };
        quote = { id: randomUUID(), organizationId: w.orgA, name: "Presupuesto", position: 2, kind: "quote" };
        otherOrgStage = { id: randomUUID(), organizationId: w.orgB, name: "Lead B", position: 1, kind: "lead" };
        await h.seedStages([lead, quote, otherOrgStage]);
      });

      it("applyStageChange: solo cambia la etapa si la esperada coincide, y audita cada cambio aplicado", async () => {
        const c = crmContact(w);
        await r.contacts.upsert(c);
        const at = new Date();
        const first = await r.crmStages.applyStageChange({
          organizationId: w.orgA,
          target: { kind: "contact", contactId: c.id },
          expectedStageId: null,
          nextStageId: lead.id,
          nextSegment: "lead",
          audit: auditEntry(w, c.id, { before: { stageId: null }, after: { stageId: lead.id } }),
          at,
        });
        expect(first).toBe(true);

        const stale = await r.crmStages.applyStageChange({
          organizationId: w.orgA,
          target: { kind: "contact", contactId: c.id },
          expectedStageId: null,
          nextStageId: quote.id,
          nextSegment: "in_progress",
          audit: auditEntry(w, c.id),
          at,
        });
        expect(stale).toBe(false);

        const found = await r.contacts.findById(c.id, w.orgA);
        expect(found!.stageId).toBe(lead.id);
        const audit = await r.audit.listByEntity(w.orgA, "contact", c.id);
        expect(audit).toHaveLength(1);
        expect(audit[0]!.before).toEqual({ stageId: null });
        expect(audit[0]!.after).toEqual({ stageId: lead.id });
      });

      it("applyStageChange: dos cambios simultáneos con la misma etapa esperada, exactamente uno gana", async () => {
        const c = crmContact(w, { stageId: lead.id });
        await r.contacts.upsert(c);
        const change = (to: PipelineStage) => ({
          organizationId: w.orgA,
          target: { kind: "contact" as const, contactId: c.id },
          expectedStageId: lead.id,
          nextStageId: to.id,
          nextSegment: "in_progress" as const,
          audit: auditEntry(w, c.id),
          at: new Date(),
        });
        const results = await Promise.all([r.crmStages.applyStageChange(change(quote)), r.crmStages.applyStageChange(change(quote))]);
        expect(results.filter(Boolean)).toHaveLength(1);
        expect(await r.audit.listByEntity(w.orgA, "contact", c.id)).toHaveLength(1);
      });

      it("applyStageChange: otra organización no puede mover el contacto ni deja auditoría", async () => {
        const c = crmContact(w, { stageId: lead.id });
        await r.contacts.upsert(c);
        const ok = await r.crmStages.applyStageChange({
          organizationId: w.orgB,
          target: { kind: "contact", contactId: c.id },
          expectedStageId: lead.id,
          nextStageId: otherOrgStage.id,
          nextSegment: null,
          audit: auditEntry(w, c.id, { organizationId: w.orgB }),
          at: new Date(),
        });
        expect(ok).toBe(false);
        expect((await r.contacts.findById(c.id, w.orgA))!.stageId).toBe(lead.id);
        expect(await r.audit.listByEntity(w.orgB, "contact", c.id)).toEqual([]);
      });

      it("auditoría: listByEntity devuelve solo la entidad pedida, la más reciente primero", async () => {
        const c = crmContact(w);
        const other = crmContact(w);
        const base = Date.now();
        await r.audit.append(auditEntry(w, c.id, { occurredAt: new Date(base - 5000) }));
        await r.audit.append(auditEntry(w, c.id, { occurredAt: new Date(base) }));
        await r.audit.append(auditEntry(w, other.id, { occurredAt: new Date(base + 1000) }));
        const list = await r.audit.listByEntity(w.orgA, "contact", c.id);
        expect(list.map((e) => e.occurredAt.getTime())).toEqual([base, base - 5000]);
        expect(await r.audit.listByEntity(w.orgB, "contact", c.id)).toEqual([]);
      });

      it("proyectos ligados a contacto con etapa: el cambio de etapa del proyecto se audita", async () => {
        const c = crmContact(w);
        await r.contacts.upsert(c);
        const p = project(w, { contactId: c.id, stageId: lead.id });
        await r.projects.save(p);
        const ok = await r.crmStages.applyStageChange({
          organizationId: w.orgA,
          target: { kind: "project", projectId: p.id },
          expectedStageId: lead.id,
          nextStageId: quote.id,
          nextSegment: null,
          audit: auditEntry(w, p.id, { entityType: "project", action: "project.stage.changed" }),
          at: new Date(),
        });
        expect(ok).toBe(true);
        const saved = (await r.projects.listByOrganization(w.orgA)).find((x) => x.id === p.id);
        expect(saved!.stageId).toBe(quote.id);
        expect(saved!.contactId).toBe(c.id);
        expect(await r.audit.listByEntity(w.orgA, "project", p.id)).toHaveLength(1);
      });
    });

    describe("CRM: búsqueda, filtros, segmentos, notas y etiquetas", () => {
      it("setTags normaliza y reemplaza las etiquetas; la búsqueda encuentra por etiqueta", async () => {
        const c = crmContact(w, { displayName: "Marta Solís" });
        await r.contacts.upsert(c);
        expect(await r.crmContacts.setTags(w.orgA, c.id, ["urgente", "presupuesto"])).toBe(true);
        expect(await r.crmContacts.setTags(w.orgA, c.id, ["fabricante"])).toBe(true);
        expect((await r.contacts.findById(c.id, w.orgA))!.tags).toEqual(["fabricante"]);
        expect(await r.crmContacts.setTags(w.orgA, randomUUID(), ["x"])).toBe(false);

        const hits = await r.crmContacts.search(w.orgA, { text: "fabricante", limit: 10 });
        expect(hits.map((h) => h.contactId)).toEqual([c.id]);
        expect(await r.crmContacts.search(w.orgA, { text: "urgente", limit: 10 })).toEqual([]);
        expect(await r.crmContacts.search(w.orgB, { text: "fabricante", limit: 10 })).toEqual([]);
      });

      it("setOwner asigna y quita el operador; el filtro por operador lo refleja", async () => {
        const c = crmContact(w);
        await r.contacts.upsert(c);
        expect(await r.crmContacts.setOwner(w.orgA, c.id, CRM_MEMBER)).toBe(true);
        expect(await r.crmContacts.countMatching(w.orgA, { ownerMembershipId: CRM_MEMBER })).toBe(1);
        expect(await r.crmContacts.setOwner(w.orgA, c.id, null)).toBe(true);
        expect(await r.crmContacts.countMatching(w.orgA, { ownerMembershipId: CRM_MEMBER })).toBe(0);
        expect(await r.crmContacts.setOwner(w.orgB, c.id, CRM_MEMBER)).toBe(false);
      });

      it("search: coincidencia exacta antes que prefijo, prefijo antes que contenido, y orden por nombre", async () => {
        await r.contacts.upsert(crmContact(w, { displayName: "Juana Pérez" }));
        await r.contacts.upsert(crmContact(w, { displayName: "Ana Ruiz" }));
        await r.contacts.upsert(crmContact(w, { displayName: "Ana" }));
        await r.contacts.upsert(crmContact(w, { displayName: "Pedro B" }));
        await r.contacts.upsert(crmContact(w, { displayName: "Pedro A" }));
        const hits = await r.crmContacts.search(w.orgA, { text: "ana", limit: 10 });
        expect(hits.map((h) => [h.displayName, h.score])).toEqual([
          ["Ana", 3],
          ["Ana Ruiz", 2],
          ["Juana Pérez", 1],
        ]);
        const pedro = await r.crmContacts.search(w.orgA, { text: "pedro", limit: 10 });
        expect(pedro.map((h) => h.displayName)).toEqual(["Pedro A", "Pedro B"]);
      });

      it("search: encuentra por teléfono (3 dígitos o más), por nombre de etapa y respeta el límite", async () => {
        const lead: PipelineStage = { id: randomUUID(), organizationId: w.orgA, name: "Lead", position: 1, kind: "lead" };
        const quote: PipelineStage = { id: randomUUID(), organizationId: w.orgA, name: "Presupuesto", position: 2, kind: "quote" };
        await h.seedStages([lead, quote]);
        const byPhone = crmContact(w, { displayName: "Sin relación", phoneE164: "+34611222333" });
        const byStage = crmContact(w, { displayName: "Otro", stageId: quote.id });
        await r.contacts.upsert(byPhone);
        await r.contacts.upsert(byStage);
        await r.contacts.upsert(crmContact(w, { displayName: "Ana 1" }));
        await r.contacts.upsert(crmContact(w, { displayName: "Ana 2" }));

        expect((await r.crmContacts.search(w.orgA, { text: "611222", limit: 10 })).map((h) => h.contactId)).toEqual([byPhone.id]);
        expect(await r.crmContacts.search(w.orgA, { text: "12", limit: 10 })).toEqual([]);
        const stageHits = await r.crmContacts.search(w.orgA, { text: "presupuesto", limit: 10 });
        expect(stageHits.map((h) => [h.contactId, h.stageKind])).toEqual([[byStage.id, "quote"]]);
        expect(await r.crmContacts.search(w.orgA, { text: "ana", limit: 1 })).toHaveLength(1);
      });

      it("countMatching y listMatching: filtran por tipo de etapa, etiqueta y segmento de bandeja", async () => {
        const quote: PipelineStage = { id: randomUUID(), organizationId: w.orgA, name: "Presupuesto", position: 2, kind: "quote" };
        const lead: PipelineStage = { id: randomUUID(), organizationId: w.orgA, name: "Lead", position: 1, kind: "lead" };
        await h.seedStages([quote, lead]);
        const inQuote = crmContact(w, { displayName: "En presupuesto", stageId: quote.id, tags: ["urgente"], segment: "in_progress" });
        const inLead = crmContact(w, { displayName: "Nuevo", stageId: lead.id, segment: "lead" });
        const noStage = crmContact(w, { displayName: "Sin etapa", segment: "other" });
        for (const c of [inQuote, inLead, noStage]) await r.contacts.upsert(c);

        expect(await r.crmContacts.countMatching(w.orgA, { stageKinds: ["quote"] })).toBe(1);
        expect(await r.crmContacts.countMatching(w.orgA, { stageKinds: ["quote", "lead"] })).toBe(2);
        expect(await r.crmContacts.countMatching(w.orgA, { tagsAll: ["urgente"] })).toBe(1);
        expect(await r.crmContacts.countMatching(w.orgA, { tagsAll: ["urgente", "otra"] })).toBe(0);
        expect(await r.crmContacts.countMatching(w.orgA, { segments: ["lead", "other"] })).toBe(2);
        expect(await r.crmContacts.countMatching(w.orgA, {})).toBe(3);
        const listed = await r.crmContacts.listMatching(w.orgA, { stageKinds: ["lead"] }, 10);
        expect(listed.map((c) => c.id)).toEqual([inLead.id]);
        expect(await r.crmContacts.countMatching(w.orgB, {})).toBe(0);
      });

      it("segmentos: se listan por nombre, guardan filtro y recuento, y no cruzan organizaciones", async () => {
        const b = segment(w, { name: "Presupuestos" });
        const a = segment(w, { name: "Activos", filter: { stageKinds: ["quote"], tagsAll: ["urgente"] } });
        await r.segments.save(b);
        await r.segments.save(a);
        await r.segments.saveCount(a.id, w.orgA, 4, new Date());
        const list = await r.segments.list(w.orgA);
        expect(list.map((s) => s.name)).toEqual(["Activos", "Presupuestos"]);
        expect(list[0]!.memberCount).toBe(4);
        expect(list[0]!.filter).toEqual({ stageKinds: ["quote"], tagsAll: ["urgente"] });
        expect(await r.segments.findById(a.id, w.orgB)).toBeNull();
        expect(await r.segments.list(w.orgB)).toEqual([]);
      });

      it("notas: de la más reciente a la más antigua, sin cruzar contactos ni organizaciones", async () => {
        const c = crmContact(w);
        const other = crmContact(w);
        await r.contacts.upsert(c);
        await r.contacts.upsert(other);
        const base = Date.now();
        await r.notes.add(note(w, c.id, "primera", new Date(base - 1000)));
        await r.notes.add(note(w, c.id, "segunda", new Date(base)));
        await r.notes.add(note(w, other.id, "ajena", new Date(base + 1000)));
        const list = await r.notes.listByContact(w.orgA, c.id, 10);
        expect(list.map((n) => n.body)).toEqual(["segunda", "primera"]);
        expect(await r.notes.listByContact(w.orgB, c.id, 10)).toEqual([]);
      });
    });
  });
}
