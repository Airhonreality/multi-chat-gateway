import { beforeEach, afterEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import type {
  ApplicationPorts,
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

export function repositoryContract(name: string, makeHarness: () => Promise<RepositoryHarness>): void {
  describe(`contrato de repositorios: ${name}`, () => {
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

    describe("outbox", () => {
      it("un item se reclama una sola vez", async () => {
        const item = await r.outbox.insert(outboxInput(w));
        const first = await r.outbox.claimPending(50, "worker-1", 60);
        expect(first.map((i) => i.id)).toContain(item);
        expect(first.find((i) => i.id === item)?.status).toBe("claimed");
        const second = await r.outbox.claimPending(50, "worker-2", 60);
        expect(second.map((i) => i.id)).not.toContain(item);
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
  });
}
