import { describe, expect, it, vi } from "vitest";
import { Gateway } from "../src/gateway";
import type { HistoryService } from "../src/history/service";
import { toIncomingText, type BaileysClient, type IncomingMessage } from "../src/socket";
import { CHANNEL, CONTACT, GROUP, ORG, makeHarness, waMessage } from "./helpers";

/**
 * Unidad 2c (DP2, camino en vivo): el evento de un mensaje entrante lleva el nombre que gana entre su pushName (rango 1,
 * marca = tiempo del mensaje) y lo que la tienda del gateway ya guarda del contacto (agenda o pushName del historial),
 * con su rango y su marca. Sin nombre guardado, el pushName va con rango 1 y la marca del propio mensaje.
 */

const LID = "123456789@lid";
/** Reloj del proceso en la prueba (makeHarness): un nombre captado ahora se guarda con esta marca. */
const RELOJ = 1_750_000_000_000;
/** Tiempo del mensaje en segundos, como lo entrega WhatsApp. Es distinto del reloj para distinguir ambos tiempos. */
const SEG_MENSAJE = 1_760_000_000;
const MARCA_MENSAJE = SEG_MENSAJE * 1000;

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function mensaje(over: Partial<IncomingMessage> = {}): IncomingMessage {
  return { jid: CONTACT, text: "hola", id: "W1", timestamp: SEG_MENSAJE, pushName: "Ana wa", fromMe: false, ...over };
}

function setup(history: HistoryService, resolvePn: (lid: string) => Promise<string | null> = async () => null) {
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
    { organizationId: ORG, channelId: CHANNEL } as never,
    logger as never,
    client as unknown as BaileysClient,
    core as never,
    {} as never,
    history,
  );
  const onMessage = client.handlers.onMessage as (m: IncomingMessage) => void;
  return { core, onMessage, logger };
}

/** Primer evento que el gateway envía al núcleo. */
function primerEvento(core: { postInbound: { mock: { calls: unknown[][] } } }): Record<string, unknown> {
  return core.postInbound.mock.calls[0]?.[0] as Record<string, unknown>;
}

describe("camino en vivo: el nombre del evento lleva su rango y su marca (DP2, unidad 2c)", () => {
  it("(a) un contacto que el gateway conoce como agenda lleva el nombre de agenda con rango 3", async () => {
    const h = makeHarness();
    h.service.captureContacts([{ jid: CONTACT, name: "Ana agenda", source: "address_book", marca: RELOJ }]);
    const { core, onMessage } = setup(h.service);

    onMessage(mensaje());
    await flush();

    expect(core.postInbound).toHaveBeenCalledTimes(1);
    // La agenda gana aunque el pushName del mensaje sea más reciente: un pushName nunca sustituye a la agenda.
    expect(primerEvento(core)).toMatchObject({ contactDisplayName: "Ana agenda", contactDisplayNameRango: 3, contactDisplayNameMarca: RELOJ });
  });

  it("(a2) un @lid cuyo número tiene nombre de agenda lleva ese nombre y su alias", async () => {
    const h = makeHarness();
    h.service.captureContacts([{ jid: CONTACT, name: "Ana agenda", source: "address_book", marca: RELOJ }]);
    const { core, onMessage } = setup(h.service, async () => CONTACT);

    onMessage(mensaje({ jid: LID, id: "W2" }));
    await flush();

    expect(primerEvento(core)).toMatchObject({
      externalContactId: LID,
      alternateContactId: CONTACT,
      contactDisplayName: "Ana agenda",
      contactDisplayNameRango: 3,
    });
  });

  it("(a3) entre dos nombres de rango 1 gana la marca más reciente: aquí, la de la tienda, posterior al mensaje", async () => {
    const h = makeHarness();
    h.setNow(MARCA_MENSAJE + 60_000);
    // La marca es la hora de recepción del contacto (D64), pasada de forma explícita: el reloj de la tienda no la fija.
    h.service.captureContacts([{ jid: CONTACT, name: "Ana notify", source: "push_name", marca: MARCA_MENSAJE + 60_000 }]);
    const { core, onMessage } = setup(h.service);

    onMessage(mensaje());
    await flush();

    expect(primerEvento(core)).toMatchObject({
      contactDisplayName: "Ana notify",
      contactDisplayNameRango: 1,
      contactDisplayNameMarca: MARCA_MENSAJE + 60_000,
    });
  });

  it("(a4) entre dos nombres de rango 1 gana el pushName del mensaje si es más reciente que el de la tienda", async () => {
    const h = makeHarness(); // reloj RELOJ, anterior a la marca del mensaje
    h.service.captureContacts([{ jid: CONTACT, name: "Ana notify", source: "push_name", marca: RELOJ }]);
    const { core, onMessage } = setup(h.service);

    onMessage(mensaje());
    await flush();

    expect(primerEvento(core)).toMatchObject({ contactDisplayName: "Ana wa", contactDisplayNameRango: 1, contactDisplayNameMarca: MARCA_MENSAJE });
  });

  it("(b) sin nombre guardado, el pushName va con rango 1 y la marca del propio mensaje, no el reloj", async () => {
    const h = makeHarness();
    const { core, onMessage } = setup(h.service);

    onMessage(mensaje());
    await flush();

    const evento = primerEvento(core);
    expect(evento).toMatchObject({ contactDisplayName: "Ana wa", contactDisplayNameRango: 1, contactDisplayNameMarca: MARCA_MENSAJE });
    expect(evento.contactDisplayNameMarca).not.toBe(RELOJ);
  });

  it("(b3) un nombre guardado sin rango (heredado, rango 0) no se envía: sin pushName, el evento queda sin nombre", async () => {
    const heredado = { texto: "Ana vieja", fuente: "agenda" as const, marca: 0, rango: 0 };
    const { core, onMessage } = setup({ nombreGuardado: () => heredado } as unknown as HistoryService);

    onMessage(mensaje({ pushName: null }));
    await flush();

    const evento = primerEvento(core);
    expect(evento.contactDisplayName).toBeNull();
    expect(evento).not.toHaveProperty("contactDisplayNameRango");
  });

  it("(b4) si la tienda falla al leer el nombre, el mensaje sale igual con su pushName y queda un aviso", async () => {
    const { core, onMessage, logger } = setup({
      nombreGuardado: () => {
        throw new Error("tienda no disponible");
      },
    } as unknown as HistoryService);

    onMessage(mensaje());
    await flush();

    expect(core.postInbound).toHaveBeenCalledTimes(1);
    expect(primerEvento(core)).toMatchObject({ contactDisplayName: "Ana wa", contactDisplayNameRango: 1, contactDisplayNameMarca: MARCA_MENSAJE });
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ error: expect.any(String) }), "gateway.stored_name_failed");
  });

  it("(b2) sin pushName ni nombre guardado, el evento no lleva rango ni marca (queda como antes)", async () => {
    const h = makeHarness();
    const { core, onMessage } = setup(h.service);

    onMessage(mensaje({ pushName: null }));
    await flush();

    const evento = primerEvento(core);
    expect(evento.contactDisplayName).toBeNull();
    expect(evento).not.toHaveProperty("contactDisplayNameRango");
    expect(evento).not.toHaveProperty("contactDisplayNameMarca");
  });
});

/** Participante sintético de un grupo (nunca un número real). */
const PARTICIPANTE = "5215500000002@s.whatsapp.net";

describe("camino en vivo: en un grupo el pushName es del participante, no del grupo (unidad 2e, DP2 regla 3)", () => {
  it("(g0) el puente desde Baileys conserva el participante del grupo (key.participant)", () => {
    const m = toIncomingText(
      waMessage({
        id: "GW0",
        jid: GROUP,
        participant: PARTICIPANTE,
        seconds: SEG_MENSAJE,
        pushName: "Carla Prueba",
        message: { conversation: "hola" },
      }),
    );

    expect(m).toMatchObject({ jid: GROUP, participant: PARTICIPANTE, pushName: "Carla Prueba" });
  });

  it("(g) un mensaje de grupo con participant y pushName: el evento no lleva ese nombre y la observación es para el participante", async () => {
    const h = makeHarness();
    const { core, onMessage } = setup(h.service);

    onMessage(mensaje({ jid: GROUP, participant: PARTICIPANTE, pushName: "Carla Prueba", id: "GW1" }));
    await flush();

    expect(primerEvento(core)).toMatchObject({ externalContactId: GROUP });
    expect(primerEvento(core).contactDisplayName).toBeNull();
    expect(primerEvento(core)).not.toHaveProperty("contactDisplayNameRango");
    expect(h.store.getName(PARTICIPANTE)).toEqual({ name: "Carla Prueba", source: "push_name", rango: 1, marca: MARCA_MENSAJE });
    expect(h.store.getName(GROUP)).toBeNull();
  });

  it("(g2) un mensaje de grupo sin participant no genera observación y el evento no lleva el pushName", async () => {
    const h = makeHarness();
    const { core, onMessage } = setup(h.service);

    onMessage(mensaje({ jid: GROUP, pushName: "Sin participante", id: "GW2" }));
    await flush();

    expect(primerEvento(core).contactDisplayName).toBeNull();
    expect(h.store.getName(GROUP)).toBeNull();
  });

  it("(g3) el nombre guardado del grupo (agenda) gana a cualquier pushName, y el participante recibe su observación", async () => {
    const h = makeHarness();
    h.service.captureContacts([{ jid: GROUP, name: "Grupo agenda", source: "address_book", marca: RELOJ }]);
    const { core, onMessage } = setup(h.service);

    onMessage(mensaje({ jid: GROUP, participant: PARTICIPANTE, pushName: "Carla Prueba", id: "GW3" }));
    await flush();

    expect(h.store.getName(PARTICIPANTE)).toMatchObject({ name: "Carla Prueba", rango: 1 });
    expect(primerEvento(core)).toMatchObject({ contactDisplayName: "Grupo agenda", contactDisplayNameRango: 3 });
  });
});
