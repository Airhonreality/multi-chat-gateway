import { describe, expect, it, vi } from "vitest";
import { cerrarLoteHistorial, reorderConversationHistory } from "../src";
import { FixedClock, ORG, SequentialIds, T0, emptyPorts, newConversation } from "./fakes";

const A = "a0000000-0000-4000-8000-0000000000aa";
const B = "a0000000-0000-4000-8000-0000000000bb";

type Reordenar = typeof reorderConversationHistory;
type Entrada = Parameters<Reordenar>[0];
type Deps = Parameters<Reordenar>[1];
type Resultado = Awaited<ReturnType<Reordenar>>;

/* Etapa (g) en el cierre de lote (D97): el cierre del lote llama a reorderConversationHistory por chat. */
describe("cierre de lote: etapa (g) por chat del lote (D97)", () => {
  async function preparar(): Promise<Deps> {
    const ports = emptyPorts();
    for (const id of [A, B]) {
      await ports.conversations.save(newConversation({ id, identityId: id }));
    }
    return { ...ports, clock: new FixedClock(T0), ids: new SequentialIds() };
  }

  it("llama a reorderConversationHistory una vez por cada chat distinto del lote", async () => {
    const deps = await preparar();
    const reordenar = vi.fn(reorderConversationHistory);

    const res = await cerrarLoteHistorial({ organizationId: ORG, conversationIds: [A, B, A, A] }, deps, reordenar);

    expect(reordenar).toHaveBeenCalledTimes(2);
    expect(reordenar.mock.calls.map(([entrada]) => entrada.conversationId)).toEqual([A, B]);
    expect(reordenar.mock.calls.every(([entrada]) => entrada.organizationId === ORG)).toBe(true);
    expect(res).toEqual({ ok: true, value: { chats: 2, reassigned: 0, fallidos: 0, fallos: [] } });
  });

  it("repetir el cierre del mismo lote no reasigna nada", async () => {
    const deps = await preparar();
    const entrada = { organizationId: ORG, conversationIds: [A, B] };

    await cerrarLoteHistorial(entrada, deps);
    const segunda = await cerrarLoteHistorial(entrada, deps);

    expect(segunda).toEqual({ ok: true, value: { chats: 2, reassigned: 0, fallidos: 0, fallos: [] } });
  });

  it("un chat que falla cuenta como fallido y no corta el cierre del resto del lote", async () => {
    const deps = await preparar();
    const reordenar = vi.fn(async (entrada: Entrada, d: Deps): Promise<Resultado> => {
      if (entrada.conversationId === A) {
        return { ok: false, error: { code: "CONCURRENT_UPDATE", message: "cambio concurrente" } } as Resultado;
      }
      return reorderConversationHistory(entrada, d);
    });

    const res = await cerrarLoteHistorial({ organizationId: ORG, conversationIds: [A, B] }, deps, reordenar);

    expect(reordenar).toHaveBeenCalledTimes(2);
    expect(res).toEqual({
      ok: true,
      value: { chats: 2, reassigned: 0, fallidos: 1, fallos: [{ conversationId: A, code: "CONCURRENT_UPDATE" }] },
    });
  });

  it("un lote sin chats no llama a reorderConversationHistory", async () => {
    const deps = await preparar();
    const reordenar = vi.fn(reorderConversationHistory);

    const res = await cerrarLoteHistorial({ organizationId: ORG, conversationIds: [] }, deps, reordenar);

    expect(reordenar).not.toHaveBeenCalled();
    expect(res).toEqual({ ok: true, value: { chats: 0, reassigned: 0, fallidos: 0, fallos: [] } });
  });

  it("un chat que lanza no corta el cierre: el otro se reordena y el resultado sigue siendo ok", async () => {
    const deps = await preparar();
    const cerrados: string[] = [];
    const reordenar = vi.fn(async (entrada: Entrada, d: Deps): Promise<Resultado> => {
      if (entrada.conversationId === A) throw new Error("fallo inesperado en el chat A");
      const resultado = await reorderConversationHistory(entrada, d);
      if (resultado.ok) cerrados.push(entrada.conversationId);
      return resultado;
    });

    const res = await cerrarLoteHistorial({ organizationId: ORG, conversationIds: [A, B] }, deps, reordenar);

    expect(reordenar).toHaveBeenCalledTimes(2);
    expect(cerrados).toEqual([B]);
    expect(res).toEqual({
      ok: true,
      value: { chats: 2, reassigned: 0, fallidos: 1, fallos: [{ conversationId: A, code: "UNEXPECTED" }] },
    });
  });
});
