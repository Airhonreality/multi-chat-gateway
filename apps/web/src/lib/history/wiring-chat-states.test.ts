import { describe, expect, it, vi } from "vitest";

const registrarEstadosImportacion = vi.fn(async (input: { estados: Array<{ chatJid: string }> }) => ({
  ok: true as const,
  value: { resultados: input.estados.map((e) => ({ chatJid: e.chatJid, updated: true })) },
}));

vi.mock("@agency/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@agency/core")>()),
  registrarEstadosImportacion: (...args: unknown[]) => registrarEstadosImportacion(...(args as [{ estados: Array<{ chatJid: string }> }])),
}));

const { createHistoryPorts } = await import("./wiring");

/**
 * Regresión del 503 de /api/gateway/history/chat-state: el contenedor vivo conserva el repositorio que creó al arrancar.
 * `setChatStates` escribe por el caso de uso con la unidad de trabajo del contenedor; no usa `container.historyRepo`
 * ni un repositorio directo, así que un contenedor de otra versión del código tampoco falla.
 */
describe("puertos de historial: estados de chat", () => {
  it("setChatStates aplica el caso de uso con la unidad de trabajo del contenedor, sin tocar historyRepo", async () => {
    const uow = { run: vi.fn() };
    const contenedorViejo = {
      client: { db: {} },
      clock: { now: () => new Date("2026-12-22T12:00:00Z") },
      ids: { next: () => "id" },
      historyImport: {},
      mediaObjects: {},
      uow,
      historyRepo: {},
    };
    const ports = createHistoryPorts({ container: contenedorViejo as never, storage: {} as never });

    const resultado = await ports.setChatStates({
      organizationId: "11111111-1111-4111-8111-111111111111",
      channelId: "ch-1",
      states: [{ chatJid: "34600111222@s.whatsapp.net", state: "complete" }],
    });

    expect(resultado).toEqual([{ chatJid: "34600111222@s.whatsapp.net", updated: true }]);
    expect(registrarEstadosImportacion).toHaveBeenCalledWith(
      {
        organizationId: "11111111-1111-4111-8111-111111111111",
        channelId: "ch-1",
        estados: [{ chatJid: "34600111222@s.whatsapp.net", state: "complete" }],
      },
      { uow },
    );
  });
});
