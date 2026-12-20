import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { channelIdentityId, reorderConversationHistory } from "@agency/core";
import { DevSecretsPort } from "@agency/mock";
import { type DbClient } from "../src/connection";
import { createLiveContainer } from "../src/live-container";
import { DrizzleHistoryRepository, type HistoryMessageInput } from "../src/history-repo";
import { DrizzleConversationRepository } from "../src/repositories";
import * as schema from "../src/schema";
import { ingestInboundText, type IngestTextInput } from "../src/transactions";
import { recalcularUltimoMensaje } from "../src/ultimo-mensaje";
import { type ConversationFixture, createConversation, openMigrated } from "./helpers";

/** lastMessageAt = hora del mensaje más reciente por tiempo; nunca retrocede. */
describe("lastMessageAt: nunca retrocede y sube con un entrante más nuevo", () => {
  let client: DbClient;
  let f: ConversationFixture;
  let repo: DrizzleConversationRepository;

  beforeEach(async () => {
    client = await openMigrated();
    f = await createConversation(client);
    repo = new DrizzleConversationRepository(client.db);
  });

  afterEach(async () => {
    await client.close();
  });

  async function leer() {
    const c = await repo.findById(f.conversationId, f.orgId);
    if (!c) throw new Error("conversación inexistente en la prueba");
    return c;
  }

  function entrante(over: Partial<IngestTextInput> = {}): IngestTextInput {
    return {
      organizationId: f.orgId,
      channelId: f.channelId,
      providerEventId: "wamid-evt-lma",
      providerMessageId: "wamid-msg-lma",
      externalContactId: f.externalId,
      contactDisplayName: "Cliente",
      text: "?",
      payloadRaw: { raw: true },
      signatureVerified: true,
      ...over,
    };
  }

  it("un guardado con un objeto leído antes no retrocede la hora del último mensaje", async () => {
    const stale = await leer();
    const reciente = new Date("2026-12-15T01:35:41.229Z");
    await repo.save({ ...stale, lastMessageAt: reciente });

    // Objeto obsoleto (hora anterior): no debe pisar la hora más reciente guardada.
    await repo.save({ ...stale, lastMessageAt: new Date("2026-12-14T22:18:50Z") });

    expect((await leer()).lastMessageAt?.toISOString()).toBe(reciente.toISOString());
  });

  it("un entrante más nuevo sube lastMessageAt", async () => {
    const antes = await leer();
    await repo.save({ ...antes, lastMessageAt: new Date("2020-01-01T00:00:00Z") });

    const inicio = Date.now();
    await ingestInboundText(client.db, entrante());

    const despues = (await leer()).lastMessageAt!.getTime();
    expect(despues).toBeGreaterThanOrEqual(inicio - 1000);
    expect(despues).toBeGreaterThan(Date.parse("2020-01-01T00:00:00Z"));
  });

  it("un entrante no baja una hora guardada que ya es más reciente", async () => {
    const futuro = new Date("2099-01-01T00:00:00Z");
    await repo.save({ ...(await leer()), lastMessageAt: futuro });

    await ingestInboundText(client.db, entrante());

    expect((await leer()).lastMessageAt?.toISOString()).toBe(futuro.toISOString());
  });
});

type MensajeEstado = (typeof schema.messageStatusEnum.enumValues)[number];

/*
 * Hora del último mensaje (D8, C8) y rango de marcas (D69). El recálculo es la etapa de orden de la bandeja: deja
 * conversations.last_message_at en la hora del último mensaje real, o en NULL si no hay ninguno.
 */
describe("último mensaje: recálculo de la bandeja y escrituras con rango (D8, C8, D69)", () => {
  let client: DbClient;
  let f: ConversationFixture;
  let repo: DrizzleConversationRepository;

  beforeEach(async () => {
    client = await openMigrated();
    f = await createConversation(client);
    repo = new DrizzleConversationRepository(client.db);
  });

  afterEach(async () => {
    await client.close();
  });

  /** Conversación extra en la misma organización, con su hora de creación fijada. */
  async function otraConversacion(creada: string): Promise<string> {
    const externalId = `+3461${randomUUID().replace(/\D/g, "").slice(0, 9)}`;
    const [row] = await client.db
      .insert(schema.conversations)
      .values({
        organizationId: f.orgId,
        channelId: f.channelId,
        identityId: channelIdentityId(f.orgId, externalId),
        automode: "AI_ON",
        version: 0,
        createdAt: new Date(creada),
        updatedAt: new Date(creada),
      })
      .returning({ id: schema.conversations.id });
    return row!.id;
  }

  /** Mensaje escrito directamente: fija estado, origen, marca y hora de creación. */
  async function mensaje(
    conversationId: string,
    seq: number,
    o: {
      status?: MensajeEstado;
      origen?: "history" | "realtime";
      occurredAt?: Date | null;
      creado: string;
      saliente?: boolean;
    },
  ): Promise<void> {
    await client.db.insert(schema.messages).values({
      organizationId: f.orgId,
      conversationId,
      channelId: f.channelId,
      seq,
      direction: o.saliente ? "outbound" : "inbound",
      authorType: o.saliente ? "human" : "contact",
      contentType: "text",
      body: `m${seq}`,
      content: { type: "text", text: `m${seq}` },
      status: o.status ?? "received",
      origin: o.origen ?? "realtime",
      clientRef: `${conversationId}-${seq}`,
      occurredAt: o.occurredAt ?? null,
      createdAt: new Date(o.creado),
    });
  }

  /** lastMessageAt de una conversación leído por el repositorio, en ISO, o null. */
  async function ultimoDe(conversationId: string): Promise<string | null> {
    const c = await repo.findById(conversationId, f.orgId);
    return c?.lastMessageAt ? c.lastMessageAt.toISOString() : null;
  }

  /** Foto de la bandeja: conversación -> lastMessageAt en ISO (o null). */
  async function fotoBandeja(): Promise<Record<string, string | null>> {
    const foto: Record<string, string | null> = {};
    for (const c of await repo.listByOrganization(f.orgId)) foto[c.id] = c.lastMessageAt?.toISOString() ?? null;
    return foto;
  }

  /** Entrada de historial para la conversación de la fixture. */
  function entradaHistorial(providerMessageId: string, occurredAt: Date): HistoryMessageInput {
    return {
      organizationId: f.orgId,
      channelId: f.channelId,
      conversationId: f.conversationId,
      providerMessageId,
      direction: "inbound",
      authorType: "contact",
      contentType: "text",
      body: "hola",
      content: { type: "text", text: "hola" },
      occurredAt,
      quotedProviderMessageId: null,
      senderJid: null,
      senderDisplayName: null,
    };
  }

  it("ordena por último mensaje real descendente; sin mensaje real, por creación y no al final", async () => {
    await mensaje(f.conversationId, 1, { origen: "history", occurredAt: new Date("2026-12-10T10:00:00Z"), creado: "2026-12-20T12:00:00Z" });
    const b = await otraConversacion("2026-12-01T00:00:00Z");
    await mensaje(b, 1, { origen: "history", occurredAt: new Date("2026-12-15T08:30:00Z"), creado: "2026-12-20T12:00:00Z" });
    const c = await otraConversacion("2026-12-12T00:00:00Z");

    await recalcularUltimoMensaje(client.db, f.orgId);

    expect((await repo.listByOrganization(f.orgId)).map((x) => x.id)).toEqual([b, c, f.conversationId]);
  });

  it("reservas y envíos sin confirmar no cuentan; un envío fallido sí", async () => {
    const d = await otraConversacion("2026-12-01T00:00:00Z");
    await mensaje(d, 1, { status: "queued", saliente: true, creado: "2026-12-18T10:00:00Z" });
    await mensaje(d, 2, { status: "sending", saliente: true, creado: "2026-12-18T10:01:00Z" });
    await mensaje(d, 3, { status: "draft", saliente: true, creado: "2026-12-18T10:02:00Z" });
    await mensaje(d, 4, { status: "canceled", saliente: true, creado: "2026-12-18T10:03:00Z" });
    const e = await otraConversacion("2026-12-01T00:00:00Z");
    await mensaje(e, 1, { status: "failed", saliente: true, creado: "2026-12-11T09:00:00Z" });

    await recalcularUltimoMensaje(client.db, f.orgId);

    expect(await ultimoDe(d)).toBeNull();
    expect(await ultimoDe(e)).toBe("2026-12-11T09:00:00.000Z");
  });

  it("un mensaje en tiempo real cuenta por su hora de recepción", async () => {
    await mensaje(f.conversationId, 1, { origen: "realtime", creado: "2026-12-18T10:00:00Z" });

    await recalcularUltimoMensaje(client.db, f.orgId);

    expect(await ultimoDe(f.conversationId)).toBe("2026-12-18T10:00:00.000Z");
  });

  it("un mensaje de historial sin marca no se fecha con la hora de importación", async () => {
    await mensaje(f.conversationId, 1, { origen: "history", occurredAt: null, creado: "2026-12-20T12:00:00Z" });

    await recalcularUltimoMensaje(client.db, f.orgId);

    expect(await ultimoDe(f.conversationId)).toBeNull();
  });

  it("una marca de 1970 o fuera de rango no cuenta (D69)", async () => {
    await mensaje(f.conversationId, 1, { origen: "history", occurredAt: new Date("2026-12-10T10:00:00Z"), creado: "2026-12-20T12:00:00Z" });
    await mensaje(f.conversationId, 2, { origen: "history", occurredAt: new Date(0), creado: "2026-12-20T12:00:00Z" });
    await mensaje(f.conversationId, 3, { origen: "history", occurredAt: new Date("2300-01-01T00:00:00Z"), creado: "2026-12-20T12:00:00Z" });
    const g = await otraConversacion("2026-12-05T00:00:00Z");
    await mensaje(g, 1, { origen: "history", occurredAt: new Date(0), creado: "2026-12-20T12:00:00Z" });

    await recalcularUltimoMensaje(client.db, f.orgId);

    expect(await ultimoDe(f.conversationId)).toBe("2026-12-10T10:00:00.000Z");
    expect(await ultimoDe(g)).toBeNull();
  });

  it("marca de 1970 como la del seq 3153 (D69): no cuenta, y cuando llega su hora real el recálculo la toma", async () => {
    await mensaje(f.conversationId, 1, { origen: "history", occurredAt: new Date("2026-12-10T10:00:00Z"), creado: "2026-12-20T12:00:00Z" });
    await mensaje(f.conversationId, 2, { origen: "history", occurredAt: new Date(0), creado: "2026-12-20T12:00:00Z" });
    await recalcularUltimoMensaje(client.db, f.orgId);
    expect(await ultimoDe(f.conversationId)).toBe("2026-12-10T10:00:00.000Z");

    // La pasada de replay corrige la marca del mensaje; el recálculo solo vuelve a leerla.
    await client.db
      .update(schema.messages)
      .set({ occurredAt: new Date("2026-12-19T22:15:50.000Z") })
      .where(and(eq(schema.messages.conversationId, f.conversationId), eq(schema.messages.seq, 2)));
    await recalcularUltimoMensaje(client.db, f.orgId);
    expect(await ultimoDe(f.conversationId)).toBe("2026-12-19T22:15:50.000Z");
  });

  it("dos pasadas dan el mismo resultado y la segunda no escribe nada", async () => {
    await mensaje(f.conversationId, 1, { origen: "history", occurredAt: new Date("2026-12-10T10:00:00Z"), creado: "2026-12-20T12:00:00Z" });
    await mensaje(f.conversationId, 2, { origen: "history", occurredAt: new Date(0), creado: "2026-12-20T12:00:00Z" });
    const b = await otraConversacion("2026-12-01T00:00:00Z");
    await mensaje(b, 1, { origen: "history", occurredAt: new Date("2026-12-15T08:30:00Z"), creado: "2026-12-20T12:00:00Z" });
    const d = await otraConversacion("2026-12-01T00:00:00Z");
    await mensaje(d, 1, { status: "queued", saliente: true, creado: "2026-12-18T10:00:00Z" });

    const primera = await recalcularUltimoMensaje(client.db, f.orgId);
    const trasPrimera = await fotoBandeja();
    const segunda = await recalcularUltimoMensaje(client.db, f.orgId);
    const trasSegunda = await fotoBandeja();

    expect(primera).toEqual({ revisadas: 3, cambiadas: 2 });
    expect(segunda).toEqual({ revisadas: 3, cambiadas: 0 });
    expect(trasSegunda).toEqual(trasPrimera);
  });

  it("los empates de último mensaje siguen id descendente, en cada pasada", async () => {
    const x = await otraConversacion("2026-12-01T00:00:00Z");
    const y = await otraConversacion("2026-12-01T00:00:00Z");
    await mensaje(x, 1, { origen: "history", occurredAt: new Date("2026-12-15T08:30:00Z"), creado: "2026-12-20T12:00:00Z" });
    await mensaje(y, 1, { origen: "history", occurredAt: new Date("2026-12-15T08:30:00Z"), creado: "2026-12-20T12:00:00Z" });
    const esperado = [x, y].sort((p, q) => (p < q ? 1 : -1));
    const delPar = (ids: string[]) => ids.filter((id) => esperado.includes(id));

    await recalcularUltimoMensaje(client.db, f.orgId);
    const primera = delPar((await repo.listByOrganization(f.orgId)).map((c) => c.id));
    await recalcularUltimoMensaje(client.db, f.orgId);
    const segunda = delPar((await repo.listByOrganization(f.orgId)).map((c) => c.id));

    expect(primera).toEqual(esperado);
    expect(segunda).toEqual(esperado);
  });

  it("un mensaje de historial con marca de 1970 no fija la hora de una conversación sin último mensaje (D69)", async () => {
    await new DrizzleHistoryRepository(client.db).upsertHistoryMessage(entradaHistorial("WA-1970", new Date(0)));

    expect(await ultimoDe(f.conversationId)).toBeNull();
  });

  it("un mensaje de historial fuera de rango no adelanta la hora; uno válido sí", async () => {
    const historial = new DrizzleHistoryRepository(client.db);
    await historial.upsertHistoryMessage(entradaHistorial("WA-ok", new Date("2026-12-10T10:00:00Z")));
    await historial.upsertHistoryMessage(entradaHistorial("WA-futuro", new Date("2300-01-01T00:00:00Z")));

    expect(await ultimoDe(f.conversationId)).toBe("2026-12-10T10:00:00.000Z");
  });

  it("guardar una conversación con 1970 o fuera de rango no fija la hora; una válida sí", async () => {
    const base = (await repo.findById(f.conversationId, f.orgId))!;

    await repo.save({ ...base, lastMessageAt: new Date(0) });
    expect(await ultimoDe(f.conversationId)).toBeNull();

    await repo.save({ ...base, lastMessageAt: new Date("2300-01-01T00:00:00Z") });
    expect(await ultimoDe(f.conversationId)).toBeNull();

    await repo.save({ ...base, lastMessageAt: new Date("2026-12-10T10:00:00Z") });
    expect(await ultimoDe(f.conversationId)).toBe("2026-12-10T10:00:00.000Z");
  });

  /* Etapa (g) cableada en el cierre de un chat: reorderConversationHistory del contenedor vivo (D8, §3.7). */
  async function contenedor() {
    return createLiveContainer({ pglite: client, secrets: new DevSecretsPort() });
  }

  it("etapa (g) por lote: reordenar un lote repetido no cambia la hora ni los mensajes", async () => {
    await mensaje(f.conversationId, 1, { origen: "history", occurredAt: new Date("2026-12-10T10:00:00Z"), creado: "2026-12-20T12:00:00Z" });
    await mensaje(f.conversationId, 2, { origen: "history", occurredAt: new Date("2026-12-11T09:00:00Z"), creado: "2026-12-20T12:00:01Z" });
    const c = await contenedor();
    const entrada = { organizationId: f.orgId, conversationId: f.conversationId };

    expect((await reorderConversationHistory(entrada, c)).ok).toBe(true);
    expect(await ultimoDe(f.conversationId)).toBe("2026-12-11T09:00:00.000Z");

    const segunda = await reorderConversationHistory(entrada, c);
    expect(segunda.ok && segunda.value.reassigned).toBe(0);
    expect(await ultimoDe(f.conversationId)).toBe("2026-12-11T09:00:00.000Z");
    expect((await recalcularUltimoMensaje(client.db, f.orgId)).cambiadas).toBe(0);
  });

  it("etapa (g) por lote: una marca de 1970 no entra en la hora del último mensaje", async () => {
    await mensaje(f.conversationId, 1, { origen: "history", occurredAt: new Date(0), creado: "2026-12-20T12:00:00Z" });
    await mensaje(f.conversationId, 2, { origen: "history", occurredAt: new Date("2026-12-11T09:00:00Z"), creado: "2026-12-20T12:00:01Z" });
    const solo1970 = await otraConversacion("2026-12-01T00:00:00Z");
    await mensaje(solo1970, 1, { origen: "history", occurredAt: new Date(0), creado: "2026-12-20T12:00:00Z" });
    const c = await contenedor();

    await reorderConversationHistory({ organizationId: f.orgId, conversationId: f.conversationId }, c);
    await reorderConversationHistory({ organizationId: f.orgId, conversationId: solo1970 }, c);
    expect(await ultimoDe(f.conversationId)).toBe("2026-12-11T09:00:00.000Z");
    expect(await ultimoDe(solo1970)).toBeNull();
  });

  it("etapa (g) por lote: una conversación sin mensajes conserva createdAt como clave de la bandeja (§3.7)", async () => {
    const a = await otraConversacion("2026-12-11T00:00:00Z"); // sin mensajes
    const b = await otraConversacion("2026-12-01T00:00:00Z");
    await mensaje(b, 1, { origen: "history", occurredAt: new Date("2026-12-15T08:30:00Z"), creado: "2026-12-20T12:00:00Z" });
    const sinMensajes = await otraConversacion("2026-12-05T00:00:00Z");
    const c = await contenedor();
    for (const conversationId of [a, b, sinMensajes]) {
      await reorderConversationHistory({ organizationId: f.orgId, conversationId }, c);
    }

    expect(await ultimoDe(a)).toBeNull();
    expect(await ultimoDe(sinMensajes)).toBeNull();
    expect(await ultimoDe(b)).toBe("2026-12-15T08:30:00.000Z");
    const orden = (await repo.listByOrganization(f.orgId)).map((x) => x.id).filter((id) => [a, b, sinMensajes].includes(id));
    expect(orden).toEqual([b, a, sinMensajes]);
  });

  it("entrada de organización: recalcula toda la organización o solo las conversaciones indicadas", async () => {
    await mensaje(f.conversationId, 1, { origen: "history", occurredAt: new Date("2026-12-10T10:00:00Z"), creado: "2026-12-20T12:00:00Z" });
    const y = await otraConversacion("2026-12-01T00:00:00Z");
    await mensaje(y, 1, { origen: "history", occurredAt: new Date("2026-12-12T10:00:00Z"), creado: "2026-12-20T12:00:00Z" });

    expect(await recalcularUltimoMensaje(client.db, f.orgId, [])).toEqual({ revisadas: 0, cambiadas: 0 });
    expect(await recalcularUltimoMensaje(client.db, f.orgId, [y])).toEqual({ revisadas: 1, cambiadas: 1 });
    expect(await ultimoDe(f.conversationId)).toBeNull();
    expect(await ultimoDe(y)).toBe("2026-12-12T10:00:00.000Z");

    expect(await recalcularUltimoMensaje(client.db, f.orgId)).toEqual({ revisadas: 2, cambiadas: 1 });
    expect(await ultimoDe(f.conversationId)).toBe("2026-12-10T10:00:00.000Z");
  });
});
