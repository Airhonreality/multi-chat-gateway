import { describe, expect, it, vi } from "vitest";
import { Gateway } from "../src/gateway";
import type { IncomingMessage, BaileysClient } from "../src/socket";

function setup(resolvePn: (lid: string) => Promise<string | null>) {
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const core = { postInbound: vi.fn().mockResolvedValue(undefined), postHealth: vi.fn().mockResolvedValue(undefined) };
  const client = {
    handlers: {} as Record<string, unknown>,
    isConnected: false,
    qrCode: "",
    isStopping: false,
    resolvePn: vi.fn(resolvePn),
  };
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
  return { gateway, logger, core, client, onMessage };
}

function mensaje(jid: string, id: string): IncomingMessage {
  return { jid, text: "hola", id, timestamp: 1_800_000_000, pushName: "Ana", fromMe: false };
}

function primerEvento(core: { postInbound: { mock: { calls: unknown[][] } } }): Record<string, unknown> {
  return core.postInbound.mock.calls[0]?.[0] as Record<string, unknown>;
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const LID = "123456789@lid";
const PN = "34600111222@s.whatsapp.net";

describe("contacto llegado por @lid con número conocido", () => {
  it("lleva alternateContactId con el número cuando resolvePn lo conoce", async () => {
    const { client, core, onMessage } = setup(async () => PN);
    onMessage(mensaje(LID, "L1"));
    await flush();
    expect(client.resolvePn).toHaveBeenCalledWith(LID);
    expect(core.postInbound).toHaveBeenCalledTimes(1);
    expect(core.postInbound).toHaveBeenCalledWith(
      expect.objectContaining({ externalContactId: LID, alternateContactId: PN, providerMessageId: "L1" }),
    );
  });

  it("sin número conocido el evento queda como antes (sin alternateContactId)", async () => {
    const { core, onMessage } = setup(async () => null);
    onMessage(mensaje(LID, "L2"));
    await flush();
    expect(core.postInbound).toHaveBeenCalledTimes(1);
    const evento = primerEvento(core);
    expect(evento.externalContactId).toBe(LID);
    expect(evento).not.toHaveProperty("alternateContactId");
  });

  it("si resolvePn falla, el mensaje se entrega igual sin alternateContactId y se registra un aviso", async () => {
    const { logger, core, onMessage } = setup(async () => {
      throw new Error("almacén de mapeos no disponible");
    });
    onMessage(mensaje(LID, "L3"));
    await flush();
    expect(core.postInbound).toHaveBeenCalledTimes(1);
    expect(primerEvento(core)).not.toHaveProperty("alternateContactId");
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ error: expect.any(String) }), "gateway.lid_resolve_failed");
  });

  it("un mensaje de número normal no consulta resolvePn y no lleva alternateContactId", async () => {
    const { client, core, onMessage } = setup(async () => PN);
    onMessage(mensaje(PN, "M1"));
    await flush();
    expect(client.resolvePn).not.toHaveBeenCalled();
    expect(primerEvento(core)).not.toHaveProperty("alternateContactId");
  });
});
