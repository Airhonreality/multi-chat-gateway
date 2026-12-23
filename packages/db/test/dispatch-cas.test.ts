import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { and, count, eq } from "drizzle-orm";
import { type DbClient, withTenant } from "../src/connection";
import { casAdvanceConversation } from "../src/repositories";
import { dispatchMessage } from "./dispatch-referencia";
import * as schema from "../src/schema";
import { type ConversationFixture, createConversation, openMigrated } from "./helpers";

/**
 * Concurrencia de despacho (docs/03 §4.2). PGlite usa una única conexión y serializa las
 * transacciones: las pruebas comprueban la regla CAS con llamadas simultáneas (Promise.all)
 * y el orden resultante. La contención real entre conexiones se valida contra Postgres de
 * servidor en E12 (ver docs/decisions/e5-base-de-datos.md).
 */
describe("E5: concurrencia de despacho con CAS", () => {
  let client: DbClient;
  let f: ConversationFixture;

  beforeEach(async () => {
    client = await openMigrated();
    f = await createConversation(client, { automode: "AI_ON", version: 0 });
  });

  afterEach(async () => {
    await client.close();
  });

  async function countRows(table: "messages" | "outbox" | "ai_drafts"): Promise<number> {
    if (table === "messages") {
      const [r] = await client.db.select({ n: count() }).from(schema.messages)
        .where(eq(schema.messages.conversationId, f.conversationId));
      return Number(r?.n ?? 0);
    }
    if (table === "outbox") {
      const [r] = await client.db.select({ n: count() }).from(schema.outbox)
        .where(eq(schema.outbox.organizationId, f.orgId));
      return Number(r?.n ?? 0);
    }
    const [r] = await client.db.select({ n: count() }).from(schema.aiDrafts)
      .where(and(eq(schema.aiDrafts.conversationId, f.conversationId), eq(schema.aiDrafts.reason, "automode_changed")));
    return Number(r?.n ?? 0);
  }

  it("dos despachos de IA simultáneos con la misma versión: exactamente uno gana", async () => {
    const [a, b] = await Promise.all([
      dispatchMessage(client.db, { organizationId: f.orgId, conversationId: f.conversationId, actor: "ai", expectedVersion: 0, text: "Respuesta A" }),
      dispatchMessage(client.db, { organizationId: f.orgId, conversationId: f.conversationId, actor: "ai", expectedVersion: 0, text: "Respuesta B" }),
    ]);
    const results = [a, b];
    expect(results.filter((r) => !r.canceled)).toHaveLength(1);
    expect(results.filter((r) => r.canceled && r.reason === "automode_changed")).toHaveLength(1);

    expect(await countRows("messages")).toBe(1);
    expect(await countRows("outbox")).toBe(1);
    expect(await countRows("ai_drafts")).toBe(1);

    const [conv] = await client.db.select().from(schema.conversations).where(eq(schema.conversations.id, f.conversationId));
    expect(conv!.version).toBe(1);
    expect(conv!.lastSeq).toBe(1);
  });

  it("filas afectadas por el CAS: de dos actualizaciones simultáneas, una afecta 1 fila y la otra 0", async () => {
    const attempts = await Promise.all([1, 2].map(() =>
      withTenant(client.db, f.orgId, (tx) =>
        casAdvanceConversation(tx, {
          id: f.conversationId,
          organizationId: f.orgId,
          expectedVersion: 0,
          requireAiOn: true,
        }),
      ),
    ));
    const rowCounts = attempts.map((r) => r?.rowCount ?? 0).sort();
    expect(rowCounts).toEqual([0, 1]);
  });

  it("un envío humano concurrente con un borrador de IA: el humano gana el hilo y la IA se cancela", async () => {
    const [human, ai] = await Promise.all([
      dispatchMessage(client.db, { organizationId: f.orgId, conversationId: f.conversationId, actor: "human", expectedVersion: null, text: "Hola, soy Ana" }),
      dispatchMessage(client.db, { organizationId: f.orgId, conversationId: f.conversationId, actor: "ai", expectedVersion: 0, text: "Borrador de IA" }),
    ]);
    expect(human.canceled).toBe(false);
    expect(ai.canceled).toBe(true);

    const [conv] = await client.db.select().from(schema.conversations).where(eq(schema.conversations.id, f.conversationId));
    expect(conv!.automode).toBe("HUMAN");
    expect(conv!.version).toBe(2);

    const messages = await client.db.select().from(schema.messages).where(eq(schema.messages.conversationId, f.conversationId));
    expect(messages).toHaveLength(1);
    expect(messages[0]!.authorType).toBe("human");
  });

  it("envíos humanos concurrentes obtienen números de secuencia distintos y consecutivos", async () => {
    const results = await Promise.all(
      [1, 2, 3, 4, 5].map((i) =>
        dispatchMessage(client.db, { organizationId: f.orgId, conversationId: f.conversationId, actor: "human", expectedVersion: null, text: `Mensaje ${i}` }),
      ),
    );
    const seqs = results.map((r) => (r.canceled ? null : r.seq)).sort((x, y) => (x ?? 0) - (y ?? 0));
    expect(seqs).toEqual([1, 2, 3, 4, 5]);
    expect(await countRows("messages")).toBe(5);
  });

  it("la IA con una versión obsoleta no envía tras una intervención humana previa", async () => {
    await dispatchMessage(client.db, { organizationId: f.orgId, conversationId: f.conversationId, actor: "human", expectedVersion: null, text: "Lo atiendo yo" });
    const late = await dispatchMessage(client.db, { organizationId: f.orgId, conversationId: f.conversationId, actor: "ai", expectedVersion: 0, text: "Tarde" });
    expect(late).toEqual({ canceled: true, messageId: null, seq: null, version: null, reason: "automode_changed", modeChanged: false });
    expect(await countRows("messages")).toBe(1);
    expect(await countRows("ai_drafts")).toBe(1);
  });

  it("envío manual con IA activa: modeChanged true, pasa a HUMAN y avanza la versión dos veces", async () => {
    const res = await dispatchMessage(client.db, { organizationId: f.orgId, conversationId: f.conversationId, actor: "human", expectedVersion: null, text: "Te atiendo yo" });
    expect(res).toMatchObject({ canceled: false, seq: 1, version: 2, modeChanged: true });

    const [conv] = await client.db.select().from(schema.conversations).where(eq(schema.conversations.id, f.conversationId));
    expect(conv!.automode).toBe("HUMAN");
    expect(conv!.automodeReason).toBe("Respuesta manual del operador");
    expect(conv!.automodeChangedAt).not.toBeNull();
    expect(conv!.version).toBe(2);
    expect(conv!.lastSeq).toBe(1);
  });

  it("envío manual con la conversación ya en HUMAN: modeChanged false y un solo avance de versión", async () => {
    const h = await createConversation(client, { automode: "HUMAN", version: 0 });
    const res = await dispatchMessage(client.db, { organizationId: h.orgId, conversationId: h.conversationId, actor: "human", expectedVersion: null, text: "Hola" });
    expect(res).toMatchObject({ canceled: false, version: 1, modeChanged: false });

    const [conv] = await client.db.select().from(schema.conversations).where(eq(schema.conversations.id, h.conversationId));
    expect(conv!.automode).toBe("HUMAN");
    expect(conv!.automodeReason).toBeNull();
  });

  it("la IA exige expectedVersion", async () => {
    await expect(
      dispatchMessage(client.db, { organizationId: f.orgId, conversationId: f.conversationId, actor: "ai", expectedVersion: null, text: "x" }),
    ).rejects.toThrow(/expectedVersion/);
  });
});
