import { describe, expect, it, vi } from "vitest";

const setHistoryStatesByChatJid = vi.fn(async (_org: string, _canal: string, estados: Array<{ chatJid: string }>) =>
  estados.map((e) => ({ chatJid: e.chatJid, updated: true })),
);

vi.mock("@agency/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@agency/db")>()),
  createHistoryRepository: () => ({ setHistoryStatesByChatJid }),
}));

const { createHistoryPorts } = await import("./wiring");

/**
 * Regresión del 503 de /api/gateway/history/chat-state: el contenedor vivo conserva el repositorio que creó al arrancar.
 * Un proceso arrancado antes de añadir `setHistoryStatesByChatJid` tiene un `historyRepo` sin ese método. Los puertos
 * deben escribir con su propio repositorio, nunca con `container.historyRepo`.
 */
describe("puertos de historial: estados de chat", () => {
  it("setChatStates escribe con el repositorio de la fábrica aunque el contenedor tenga uno sin el método", async () => {
    const contenedorViejo = {
      client: { db: {} },
      clock: { now: () => new Date("2026-12-22T12:00:00Z") },
      ids: { next: () => "id" },
      historyImport: {},
      mediaObjects: {},
      historyRepo: {},
    };
    const ports = createHistoryPorts({ container: contenedorViejo as never, storage: {} as never });

    const resultado = await ports.setChatStates({
      organizationId: "11111111-1111-4111-8111-111111111111",
      channelId: "ch-1",
      states: [{ chatJid: "34600111222@s.whatsapp.net", state: "complete" }],
    });

    expect(resultado).toEqual([{ chatJid: "34600111222@s.whatsapp.net", updated: true }]);
    expect(setHistoryStatesByChatJid).toHaveBeenCalledWith("11111111-1111-4111-8111-111111111111", "ch-1", [
      { chatJid: "34600111222@s.whatsapp.net", state: "complete" },
    ]);
  });
});
