import { describe, expect, it, vi } from "vitest";
import { Gateway } from "../src/gateway";
import type { BaileysClient, IncomingMessage } from "../src/socket";
import { makeHarness } from "./helpers";

/**
 * Unidad 2g del lado del gateway (D78): el participante de un mensaje de grupo que llega con @lid lleva su teléfono
 * (`alternateJid`) cuando el almacén de Baileys conoce su mapeo. Es la misma función que en los chats (phoneJidOfLid). Sin
 * mapeo no lleva nada y el evento sale como antes; un fallo de la consulta no pierde el mensaje y deja aviso. Datos sintéticos.
 */

const GRUPO = "120363000000000000@g.us";
const LID = "200000000000002@lid";
const TELEFONO = "5215500000002@s.whatsapp.net";
const SEG_MENSAJE = 1_760_000_000;
const RELOJ = 1_750_000_000_000;

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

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
  new Gateway(
    { organizationId: "org-1", channelId: "ch-1" } as never,
    logger as never,
    client as unknown as BaileysClient,
    core as never,
    {} as never,
    makeHarness().service,
    () => RELOJ,
  );
  const onMessage = client.handlers.onMessage as (m: IncomingMessage) => void;
  return { core, client, onMessage, logger };
}

/** Mensaje de texto de un grupo escrito por `participant`. */
function mensajeDeGrupo(participant: string, id: string): IncomingMessage {
  return { jid: GRUPO, participant, text: "hola", id, timestamp: SEG_MENSAJE, pushName: "Carla Prueba", fromMe: false };
}

function primerEvento(core: { postInbound: { mock: { calls: unknown[][] } } }): Record<string, unknown> {
  return core.postInbound.mock.calls[0]?.[0] as Record<string, unknown>;
}

describe("participante @lid de un grupo: su teléfono viaja en el evento (unidad 2g, D78)", () => {
  it("(a1) un participante @lid con mapeo conocido lleva alternateJid con su teléfono", async () => {
    const { client, core, onMessage } = setup(async () => TELEFONO);
    onMessage(mensajeDeGrupo(LID, "G-1"));
    await flush();

    expect(client.resolvePn).toHaveBeenCalledWith(LID);
    expect(core.postInbound).toHaveBeenCalledTimes(1);
    expect(primerEvento(core)).toMatchObject({ externalContactId: GRUPO, participant: { jid: LID, alternateJid: TELEFONO } });
  });

  it("(a2) sin mapeo conocido el participante no lleva alternateJid y el evento sale como antes", async () => {
    const { core, onMessage } = setup(async () => null);
    onMessage(mensajeDeGrupo(LID, "G-2"));
    await flush();

    expect(core.postInbound).toHaveBeenCalledTimes(1);
    expect(primerEvento(core).participant).toMatchObject({ jid: LID, displayName: "Carla Prueba" });
    expect(primerEvento(core).participant).not.toHaveProperty("alternateJid");
  });

  it("(a3) un participante que ya es un teléfono no consulta el mapeo y no lleva alternateJid", async () => {
    const { client, core, onMessage } = setup(async () => "otro@s.whatsapp.net");
    onMessage(mensajeDeGrupo(TELEFONO, "G-3"));
    await flush();

    expect(client.resolvePn).not.toHaveBeenCalled();
    expect(primerEvento(core).participant).toMatchObject({ jid: TELEFONO });
    expect(primerEvento(core).participant).not.toHaveProperty("alternateJid");
  });

  it("(a4) si la consulta del mapeo falla, el mensaje sale igual sin alternateJid y queda un aviso", async () => {
    const { logger, core, onMessage } = setup(async () => {
      throw new Error("almacén de mapeos no disponible");
    });
    onMessage(mensajeDeGrupo(LID, "G-4"));
    await flush();

    expect(core.postInbound).toHaveBeenCalledTimes(1);
    expect(primerEvento(core).participant).not.toHaveProperty("alternateJid");
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ error: expect.any(String) }), "gateway.lid_resolve_failed");
  });
});
