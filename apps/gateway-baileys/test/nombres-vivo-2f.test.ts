import type { WAMessage } from "@whiskeysockets/baileys";
import { describe, expect, it, vi } from "vitest";
import { Gateway } from "../src/gateway";
import type { HistoryService } from "../src/history/service";
import type { BaileysClient, IncomingMessage } from "../src/socket";
import { CHANNEL, CONTACT, GROUP, ORG, makeHarness, waMessage } from "./helpers";

/**
 * Unidad 2f del lado del gateway (D74 y D75). D74: el pushName de un chat individual en vivo se guarda en la tienda como
 * observación de rango 1 con la marca de su mensaje (la hora real; el reloj de recepción solo si falta, D69). D75: el
 * participante de un mensaje de grupo llega en el evento con su nombre resuelto (rango y marca), y el nombre del grupo no
 * cambia. Un mensaje propio no genera observación; un fallo de la tienda no pierde el mensaje y deja aviso en el log.
 * Datos sintéticos.
 */

const PARTICIPANTE = "5215500000002@s.whatsapp.net";
/** Tiempo del mensaje en segundos, como lo entrega WhatsApp. Distinto del reloj para distinguir ambos tiempos. */
const SEG_MENSAJE = 1_760_000_000;
const MARCA_MENSAJE = SEG_MENSAJE * 1000;
/** Reloj de recepción inyectado en el gateway y en la tienda de la prueba. */
const RELOJ = 1_750_000_000_000;

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function mensaje(over: Partial<IncomingMessage> = {}): IncomingMessage {
  return { jid: CONTACT, text: "hola", id: "W1", timestamp: SEG_MENSAJE, pushName: "Ana wa", fromMe: false, ...over };
}

function setup(history: HistoryService) {
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const core = { postInbound: vi.fn().mockResolvedValue(undefined), postHealth: vi.fn().mockResolvedValue(undefined) };
  const client = {
    handlers: {} as Record<string, unknown>,
    isConnected: false,
    qrCode: "",
    isStopping: false,
    resolvePn: vi.fn(async () => null),
  };
  new Gateway(
    { organizationId: ORG, channelId: CHANNEL } as never,
    logger as never,
    client as unknown as BaileysClient,
    core as never,
    {} as never,
    history,
    () => RELOJ,
  );
  const onMessage = client.handlers.onMessage as (m: IncomingMessage) => void;
  const onRealtime = client.handlers.onRealtime as (m: WAMessage) => void;
  return { core, onMessage, onRealtime, logger };
}

/** Primer evento que el gateway envía al núcleo. */
function primerEvento(core: { postInbound: { mock: { calls: unknown[][] } } }): Record<string, unknown> {
  return core.postInbound.mock.calls[0]?.[0] as Record<string, unknown>;
}

/** Mensaje de medio (imagen) en vivo, con el pushName indicado. */
function medio(over: { id: string; jid?: string; participant?: string; pushName?: string; fromMe?: boolean }) {
  return waMessage({
    seconds: SEG_MENSAJE,
    message: { imageMessage: { mimetype: "image/jpeg", fileLength: 18 } },
    ...over,
  });
}

describe("chat individual en vivo: el pushName se guarda en la tienda (D74, unidad 2f)", () => {
  it("(a) un mensaje individual en vivo con pushName válido guarda ese nombre con rango 1 y la marca del mensaje", async () => {
    const h = makeHarness();
    const { core, onMessage } = setup(h.service);

    onMessage(mensaje());
    await flush();

    expect(h.store.getName(CONTACT)).toEqual({ name: "Ana wa", source: "push_name", rango: 1, marca: MARCA_MENSAJE });
    // El evento no cambia: sigue llevando el pushName con su rango y su marca.
    expect(primerEvento(core)).toMatchObject({ contactDisplayName: "Ana wa", contactDisplayNameRango: 1, contactDisplayNameMarca: MARCA_MENSAJE });
    expect(primerEvento(core)).not.toHaveProperty("participant");
  });

  it("(a2) sin hora válida en el mensaje, la marca de la observación es la de recepción y queda el aviso (D69)", async () => {
    const h = makeHarness();
    const { onMessage, logger } = setup(h.service);

    onMessage(mensaje({ timestamp: null }));
    await flush();

    expect(h.store.getName(CONTACT)).toMatchObject({ name: "Ana wa", rango: 1, marca: RELOJ });
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ messageId: "W1" }), "gateway.hora_mensaje_invalida");
  });

  it("(a3) un medio entrante de un chat individual en vivo guarda su pushName con la marca de su mensaje", async () => {
    const h = makeHarness();
    const { onRealtime } = setup(h.service);

    onRealtime(medio({ id: "M-a3", pushName: "Ana medio" }));

    expect(h.store.getName(CONTACT)).toEqual({ name: "Ana medio", source: "push_name", rango: 1, marca: MARCA_MENSAJE });
  });

  it("(b) un mensaje propio con pushName no genera observación", async () => {
    const h = makeHarness();
    const { onMessage } = setup(h.service);

    onMessage(mensaje({ fromMe: true, pushName: "Yo propio" }));
    await flush();

    expect(h.store.getName(CONTACT)).toBeNull();
  });

  it("(b2) un medio propio en vivo con pushName no genera observación (guarda)", async () => {
    const h = makeHarness();
    const { onRealtime } = setup(h.service);

    onRealtime(medio({ id: "M-b2", fromMe: true, pushName: "Yo propio" }));

    expect(h.store.getName(CONTACT)).toBeNull();
  });

  it("(k1) si la tienda falla al guardar el pushName, el mensaje sale igual y queda aviso en el log", async () => {
    const history = {
      captureContacts: () => {
        throw new Error("tienda caida");
      },
      nombreGuardado: () => null,
    } as unknown as HistoryService;
    const { core, onMessage, logger } = setup(history);

    onMessage(mensaje());
    await flush();

    expect(core.postInbound).toHaveBeenCalledTimes(1);
    expect(primerEvento(core)).toMatchObject({ contactDisplayName: "Ana wa", contactDisplayNameRango: 1 });
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ error: expect.stringContaining("tienda caida") }), "gateway.name_store_failed");
  });
});

describe("grupo en vivo: el participante llega al evento con su nombre (D75, unidad 2f)", () => {
  it("(c) un mensaje de grupo con participante y pushName: el evento lleva el participante con su nombre, rango 1 y la marca del mensaje", async () => {
    const h = makeHarness();
    const { core, onMessage } = setup(h.service);

    onMessage(mensaje({ jid: GROUP, participant: PARTICIPANTE, pushName: "Carla Prueba", id: "GW-c" }));
    await flush();

    expect(primerEvento(core)).toMatchObject({
      externalContactId: GROUP,
      participant: { jid: PARTICIPANTE, displayName: "Carla Prueba", displayNameRango: 1, displayNameMarca: MARCA_MENSAJE },
    });
    // El nombre del grupo no cambia: el pushName del participante no se toma como nombre del grupo (2e).
    expect(primerEvento(core).contactDisplayName).toBeNull();
    expect(primerEvento(core)).not.toHaveProperty("contactDisplayNameRango");
    expect(h.store.getName(PARTICIPANTE)).toEqual({ name: "Carla Prueba", source: "push_name", rango: 1, marca: MARCA_MENSAJE });
    expect(h.store.getName(GROUP)).toBeNull();
  });

  it("(d) un participante con agenda guardada (rango 3): el evento lleva la agenda y no el pushName", async () => {
    const h = makeHarness();
    h.service.captureContacts([{ jid: PARTICIPANTE, name: "Carla agenda", source: "address_book", marca: RELOJ }]);
    const { core, onMessage } = setup(h.service);

    onMessage(mensaje({ jid: GROUP, participant: PARTICIPANTE, pushName: "Carla Prueba", id: "GW-d" }));
    await flush();

    expect(primerEvento(core)).toMatchObject({
      participant: { jid: PARTICIPANTE, displayName: "Carla agenda", displayNameRango: 3, displayNameMarca: RELOJ },
    });
  });

  it("(e) un mensaje de grupo sin participante: el evento no lleva participante y no se rompe nada", async () => {
    const h = makeHarness();
    const { core, onMessage } = setup(h.service);

    onMessage(mensaje({ jid: GROUP, participant: null, pushName: "Sin participante", id: "GW-e" }));
    await flush();

    expect(core.postInbound).toHaveBeenCalledTimes(1);
    expect(primerEvento(core)).not.toHaveProperty("participant");
    expect(primerEvento(core).contactDisplayName).toBeNull();
    expect(h.store.getName(GROUP)).toBeNull();
  });

  it("(f) un participante sin nombre real viaja con su JID y sin rango ni marca", async () => {
    const h = makeHarness();
    const { core, onMessage } = setup(h.service);

    onMessage(mensaje({ jid: GROUP, participant: PARTICIPANTE, pushName: null, id: "GW-f" }));
    await flush();

    expect(primerEvento(core).participant).toEqual({ jid: PARTICIPANTE, displayName: null });
  });

  it("(g) un medio de grupo en vivo guarda el nombre del participante y no el del grupo", async () => {
    const h = makeHarness();
    const { onRealtime } = setup(h.service);

    onRealtime(medio({ id: "M-g", jid: GROUP, participant: PARTICIPANTE, pushName: "Carla Prueba" }));

    expect(h.store.getName(PARTICIPANTE)).toEqual({ name: "Carla Prueba", source: "push_name", rango: 1, marca: MARCA_MENSAJE });
    expect(h.store.getName(GROUP)).toBeNull();
  });

  it("(k2) si la tienda falla al leer el nombre del participante, el evento sale con su pushName y queda aviso", async () => {
    const history = {
      captureContacts: vi.fn(),
      nombreGuardado: () => {
        throw new Error("lectura caida");
      },
    } as unknown as HistoryService;
    const { core, onMessage, logger } = setup(history);

    onMessage(mensaje({ jid: GROUP, participant: PARTICIPANTE, pushName: "Carla Prueba", id: "GW-k2" }));
    await flush();

    expect(core.postInbound).toHaveBeenCalledTimes(1);
    expect(primerEvento(core)).toMatchObject({
      participant: { jid: PARTICIPANTE, displayName: "Carla Prueba", displayNameRango: 1, displayNameMarca: MARCA_MENSAJE },
    });
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ error: expect.stringContaining("lectura caida") }), "gateway.stored_name_failed");
  });
});
