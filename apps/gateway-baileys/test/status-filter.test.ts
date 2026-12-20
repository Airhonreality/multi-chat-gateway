import { describe, expect, it, vi } from "vitest";
import { Gateway } from "../src/gateway";
import { esEstado, type IncomingMessage } from "../src/socket";
import type { BaileysClient } from "../src/socket";
import { CONTACT, makeHarness, syncBatch, waMessage } from "./helpers";

function setup() {
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const core = { postInbound: vi.fn().mockResolvedValue(undefined), postHealth: vi.fn().mockResolvedValue(undefined) };
  const client = { handlers: {} as Record<string, unknown>, isConnected: false, qrCode: "", isStopping: false };
  const gateway = new Gateway(
    { organizationId: "org-1", channelId: "ch-1" } as never,
    logger as never,
    client as unknown as BaileysClient,
    core as never,
    {} as never,
    // Historial sin nombres guardados: el nombre del evento lo decide el pushName (unidad 2c).
    { nombreGuardado: () => null } as never,
  );
  const onMessage = client.handlers.onMessage as (m: IncomingMessage) => void;
  return { gateway, logger, core, onMessage };
}

function mensaje(jid: string, id: string): IncomingMessage {
  return { jid, text: "hola", id, timestamp: 1_800_000_000, pushName: "Ana", fromMe: false };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("filtro de estados (status@broadcast)", () => {
  it("esEstado reconoce status@broadcast y otros @broadcast, no chats normales", () => {
    expect(esEstado("status@broadcast")).toBe(true);
    expect(esEstado("otro@broadcast")).toBe(true);
    expect(esEstado("34600111222@s.whatsapp.net")).toBe(false);
    expect(esEstado("123-456@g.us")).toBe(false);
    expect(esEstado(undefined)).toBe(false);
  });

  it("un estado no genera evento al webhook y se cuenta en gateway.status_skipped", async () => {
    const { gateway, logger, core, onMessage } = setup();
    onMessage(mensaje("status@broadcast", "E1"));
    onMessage(mensaje("status@broadcast", "E2"));
    await flush();
    expect(core.postInbound).not.toHaveBeenCalled();
    expect(gateway.estadosOmitidos).toBe(2);
    expect(logger.info).toHaveBeenLastCalledWith({ omitidos: 2 }, "gateway.status_skipped");
    // El log no lleva datos del remitente.
    const registrado = JSON.stringify(logger.info.mock.calls);
    expect(registrado).not.toContain("Ana");
    expect(registrado).not.toContain("status@broadcast");
  });

  it("un mensaje normal sí genera evento al webhook", async () => {
    const { gateway, core, onMessage } = setup();
    onMessage(mensaje("34600111222@s.whatsapp.net", "M1"));
    await flush();
    expect(core.postInbound).toHaveBeenCalledTimes(1);
    expect(core.postInbound).toHaveBeenCalledWith(expect.objectContaining({ externalContactId: "34600111222@s.whatsapp.net", providerMessageId: "M1" }));
    expect(gateway.estadosOmitidos).toBe(0);
  });
});

describe("captura de historial: los estados no son chats", () => {
  it("un chat status@broadcast no crea entrada en el historial ni en la cola, ni sus mensajes", async () => {
    const h = makeHarness();
    h.service.captureSync(
      syncBatch({
        chats: [{ id: "status@broadcast", name: "Estados" }, { id: CONTACT, name: "Ana" }],
        messages: [
          waMessage({ id: "E1", jid: "status@broadcast", message: { imageMessage: { mimetype: "image/jpeg", fileLength: 18 } } }),
          waMessage({ id: "E2", jid: "status@broadcast", message: { conversation: "hola" } }),
        ],
        isLatest: true,
      }),
    );
    await h.service.drain();

    expect(h.store.getChat("status@broadcast")).toBeNull();
    expect(h.store.chatCounts().total).toBe(1);
    expect(h.store.queueCounts()).toEqual({ pending: 0, running: 0, done: 0, dead: 0, sin_hora: 0 });
    expect(h.core.posted).toHaveLength(0);
  });
});
